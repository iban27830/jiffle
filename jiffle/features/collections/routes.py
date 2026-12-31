import shutil
from threading import Thread

from flask import Blueprint, Response, current_app, has_app_context, jsonify, request
from sqlite3 import IntegrityError
from urllib.parse import quote, urlsplit

from jiffle.configuration.settings import Settings
from jiffle.features.collections.workflow import (
    CollectionFailure,
    collection_tag_matches,
    parse_collection_tag_modes,
    CollectionFilters,
    _limited_author,
    _operator_filter_clauses,
    build_collection_preview,
    build_tag_alias_map,
    choose_replacement_candidate,
    create_export_job,
    ensure_crop_eligible,
    expand_tag_aliases,
    export_archive_filename,
    export_archive_prefix,
    export_collection_directory,
    export_staging_directory,
    iter_export_archive,
    normalize_tags,
    parse_collection_filters,
    parse_collection_query,
    preview_export,
    replace_collection_items,
    run_export_job,
)
from jiffle.infrastructure.database.connection import get_database

collections_blueprint = Blueprint("collections_v1", __name__)


@collections_blueprint.get("/api/v1/collections")
def list_collections():
    rows = get_database().execute(
        "SELECT collection.*, COUNT(member_item.id) AS item_count, "
        "SUM(CASE WHEN limits.max_author > 0 AND authors.author_count > limits.max_author AND authors.limited_author=1 "
        "THEN 1 ELSE 0 END) AS author_warning_count "
        "FROM collections collection LEFT JOIN collection_items member "
        "ON member.collection_id=collection.id "
        "LEFT JOIN media_items member_item "
        "ON member_item.id=member.media_item_id AND member_item.deleted_at IS NULL "
        "LEFT JOIN (SELECT collection_id, COALESCE(NULLIF(LOWER(TRIM(item.author)),''),'unknown') author, "
        "COUNT(*) author_count, CASE WHEN LOWER(TRIM(COALESCE(item.author,''))) IN "
        "('', 'unknown', 'автор_неизвестен', 'ии_теггер', 'local_ai') THEN 0 ELSE 1 END limited_author "
        "FROM collection_items ci JOIN media_items item ON item.id=ci.media_item_id AND item.deleted_at IS NULL "
        "GROUP BY collection_id, COALESCE(NULLIF(LOWER(TRIM(item.author)),''),'unknown')) authors "
        "ON authors.collection_id=collection.id AND member_item.id IS NOT NULL "
        "AND authors.author=COALESCE(NULLIF(LOWER(TRIM(member_item.author)),''),'unknown') "
        "CROSS JOIN (SELECT ? max_author) limits "
        "GROUP BY collection.id ORDER BY datetime(collection.created_at) DESC, collection.id DESC",
        (current_app.config["JIFFLE_SETTINGS"].max_items_per_author,),
    ).fetchall()
    connection = get_database()
    collection_ids = [int(row["id"]) for row in rows]
    included_by_collection: dict[int, list[str]] = {}
    excluded_by_collection: dict[int, list[str]] = {}
    covers_by_collection: dict[int, list[str]] = {}
    if collection_ids:
        placeholders = ",".join("?" for _ in collection_ids)
        for tag_row in connection.execute(
            f"SELECT collection_id, tag, disposition FROM collection_tags "
            f"WHERE collection_id IN ({placeholders}) "
            f"ORDER BY collection_id, disposition, tag",
            collection_ids,
        ).fetchall():
            cid = int(tag_row["collection_id"])
            if tag_row["disposition"] == "include":
                included_by_collection.setdefault(cid, []).append(tag_row["tag"])
            elif tag_row["disposition"] == "exclude":
                excluded_by_collection.setdefault(cid, []).append(tag_row["tag"])
        for cover_row in connection.execute(
            "SELECT collection_id, media_item_id, active_revision_id FROM ("
            "SELECT member.collection_id, item.id AS media_item_id, item.active_revision_id, "
            "ROW_NUMBER() OVER (PARTITION BY member.collection_id ORDER BY member.position) AS rn "
            "FROM collection_items member "
            "JOIN media_items item ON item.id=member.media_item_id "
            f"WHERE member.collection_id IN ({placeholders}) AND item.deleted_at IS NULL"
            ") WHERE rn <= 2 ORDER BY collection_id, rn",
            collection_ids,
        ).fetchall():
            cid = int(cover_row["collection_id"])
            covers_by_collection.setdefault(cid, []).append(
                f"/api/v1/media/{cover_row['media_item_id']}/thumbnail?revision={cover_row['active_revision_id'] or 0}"
            )
    items = []
    for row in rows:
        cid = int(row["id"])
        item = dict(row)
        item["included_tags"] = included_by_collection.get(cid, [])
        item["excluded_tags"] = excluded_by_collection.get(cid, [])
        item["cover_urls"] = covers_by_collection.get(cid, [])
        items.append(item)
    return jsonify({"items": items})


@collections_blueprint.post("/api/v1/collections")
def create_collection():
    payload = request.get_json(silent=True)
    name = payload.get("name", "").strip() if isinstance(payload, dict) and isinstance(payload.get("name"), str) else ""
    if not name or len(name) > 120:
        return _error("collections.invalid_name", "Collection name is invalid.", 400)
    media_ids = payload.get("media_item_ids") if isinstance(payload, dict) else None
    query = payload.get("query", "") if isinstance(payload, dict) else ""
    included, excluded = parse_collection_query(query)
    requested_count = payload.get("requested_count") if isinstance(payload, dict) else None
    preset_id = payload.get("preset_id") if isinstance(payload, dict) else None
    try:
        included_tags = normalize_tags(list(included))
        excluded_tags = normalize_tags(list(excluded))
        if media_ids is not None:
            if not isinstance(media_ids, list) or not all(isinstance(value, int) for value in media_ids):
                raise CollectionFailure("collections.invalid_items", "media_item_ids must be an integer array.")
            if not isinstance(requested_count, int) or requested_count != len(media_ids):
                raise CollectionFailure("collections.invalid_count", "The saved composition must be complete.")
            _validate_composition(get_database(), media_ids, included_tags, excluded_tags, query=query)
            ensure_crop_eligible(get_database(), current_app.config["JIFFLE_SETTINGS"], media_ids)
        connection = get_database()
        preset = connection.execute("SELECT id, name, requested_count FROM collection_presets WHERE id=?", (preset_id,)).fetchone() if preset_id else None
        if preset_id and preset is None:
            raise CollectionFailure("collections.preset_not_found", "Preset was not found.")
        cursor = connection.execute(
            "INSERT INTO collections (name, requested_count, preset_id, preset_name, preset_query, preset_requested_count) VALUES (?, ?, ?, ?, ?, ?)",
            (name, requested_count, preset_id, preset["name"] if preset else None, query if preset else None, preset["requested_count"] if preset else None),
        )
        collection_id = int(cursor.lastrowid)
        connection.executemany(
            "INSERT INTO collection_tags (collection_id, tag, disposition) VALUES (?, ?, ?)",
            ((collection_id, tag, disposition) for disposition, tags in
             (("include", included_tags), ("exclude", excluded_tags)) for tag in tags),
        )
        if media_ids is not None:
            connection.executemany(
                "INSERT INTO collection_items (collection_id, media_item_id, position, added_at) "
                "VALUES (?, ?, ?, CURRENT_TIMESTAMP)",
                ((collection_id, media_id, position) for position, media_id in enumerate(media_ids)),
            )
        connection.commit()
    except IntegrityError:
        get_database().rollback()
        return _error("collections.name_exists", "Collection name already exists.", 409)
    except CollectionFailure as error:
        get_database().rollback()
        return _collection_error(error)
    return jsonify({"id": collection_id, "name": name}), 201


@collections_blueprint.post("/api/v1/collection-previews")
def create_collection_preview():
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return _error("collections.invalid_request", "A JSON object is required.", 400)
    try:
        raw_query = payload.get("query", "")
        included, excluded = parse_collection_query(raw_query)
        extra_filters = parse_collection_filters(raw_query)
        included = normalize_tags(list(included))
        excluded = normalize_tags(list(excluded))
        count = payload.get("requested_count")
        excluded_ids = payload.get("excluded_ids", [])
        if not isinstance(count, int) or isinstance(count, bool):
            raise CollectionFailure("collections.invalid_count", "Requested count must be an integer.")
        if not isinstance(excluded_ids, list) or not all(isinstance(value, int) for value in excluded_ids):
            raise CollectionFailure("collections.invalid_items", "excluded_ids must be an integer array.")
        settings = current_app.config["JIFFLE_SETTINGS"]
        connection = get_database()
        preview = build_collection_preview(
            connection, included, excluded, count, settings.max_items_per_author,
            tuple(excluded_ids),
            block_unreviewed=settings.trim_block_unreviewed_export,
            block_crop=settings.crop_review_enabled,
            query=raw_query,
            extra_filters=extra_filters,
            default_tag_mode=settings.search_default_mode,
        )
    except CollectionFailure as error:
        return _collection_error(error)
    revision_by_id = _active_revisions_by_media_id(
        connection, [item.id for item in preview.items]
    )
    return jsonify({
        "requested_count": preview.requested_count,
        "available_count": preview.available_count,
        "can_save": preview.can_save,
        "max_similarity": preview.max_similarity,
        "most_similar_collection": preview.most_similar_collection,
        "items": [{
            **item.__dict__,
            "content_url": _media_url(item.id, "content", revision_by_id.get(item.id)),
            "thumbnail_url": _media_url(item.id, "thumbnail", revision_by_id.get(item.id)),
        } for item in preview.items],
    })


@collections_blueprint.post("/api/v1/collection-previews/replacement")
def replace_collection_preview_item():
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return _error("collections.invalid_request", "A JSON object is required.", 400)
    current_ids = payload.get("current_ids", [])
    rejected_ids = payload.get("rejected_ids", [])
    if (not isinstance(current_ids, list) or not all(isinstance(value, int) for value in current_ids)
            or not isinstance(rejected_ids, list) or not all(isinstance(value, int) for value in rejected_ids)):
        return _error("collections.invalid_items", "Replacement identifiers are invalid.", 400)
    try:
        raw_query = payload.get("query", "")
        included, excluded = parse_collection_query(raw_query)
        extra_filters = parse_collection_filters(raw_query)
        included = normalize_tags(list(included))
        excluded = normalize_tags(list(excluded))
        settings = current_app.config["JIFFLE_SETTINGS"]
        connection = get_database()
        preview = build_collection_preview(
            connection, included, excluded, 1, settings.max_items_per_author,
            tuple(dict.fromkeys((*current_ids, *rejected_ids))),
            block_unreviewed=settings.trim_block_unreviewed_export,
            block_crop=settings.crop_review_enabled,
            query=raw_query,
            extra_filters=extra_filters,
            default_tag_mode=settings.search_default_mode,
        )
        if not preview.items:
            raise CollectionFailure("collections.replacement_unavailable", "No replacement is available.")
        item = preview.items[0]
        candidate_authors = _extract_limited_authors(connection, item.id, item.author)
        author_count = 0
        if candidate_authors and current_ids:
            placeholders = ",".join("?" for _ in current_ids)
            current_rows = connection.execute(
                "SELECT COALESCE(NULLIF(TRIM(item.author), ''), source.author) AS raw_author "
                "FROM media_items item "
                "LEFT JOIN media_sources source ON source.media_item_id = item.id "
                f"WHERE item.id IN ({placeholders}) AND item.deleted_at IS NULL",
                current_ids,
            ).fetchall()
            counts_by_author: dict[str, int] = {}
            for row in current_rows:
                row_authors = {
                    a
                    for part in str(row["raw_author"] or "").split(",")
                    if (a := _limited_author(part))
                }
                for a in row_authors:
                    counts_by_author[a] = counts_by_author.get(a, 0) + 1
            author_count = max(
                (counts_by_author.get(a, 0) for a in candidate_authors), default=0
            )
        warning = bool(settings.max_items_per_author and author_count >= settings.max_items_per_author)
    except CollectionFailure as error:
        return _collection_error(error)
    revision_id = _active_revisions_by_media_id(connection, [item.id]).get(item.id)
    return jsonify({
        **item.__dict__, "author_limit_exceeded": warning,
        "content_url": _media_url(item.id, "content", revision_id),
        "thumbnail_url": _media_url(item.id, "thumbnail", revision_id),
    })


def _extract_limited_authors(connection, media_id: int, fallback_author: str | None) -> tuple[str, ...]:
    raw_author = fallback_author
    if not raw_author or not str(raw_author).strip():
        row = connection.execute(
            "SELECT COALESCE(NULLIF(TRIM(item.author), ''), source.author) AS raw_author "
            "FROM media_items item "
            "LEFT JOIN media_sources source ON source.media_item_id = item.id "
            "WHERE item.id = ?",
            (media_id,),
        ).fetchone()
        if row is not None:
            raw_author = row["raw_author"]
    if not raw_author:
        return ()
    result: list[str] = []
    for part in str(raw_author).split(","):
        limited = _limited_author(part)
        if limited and limited not in result:
            result.append(limited)
    return tuple(result)


def _active_revisions_by_media_id(connection, media_ids: list[int]) -> dict[int, int | None]:
    if not media_ids:
        return {}
    placeholders = ",".join("?" for _ in media_ids)
    rows = connection.execute(
        f"SELECT id, active_revision_id FROM media_items WHERE id IN ({placeholders})",
        media_ids,
    ).fetchall()
    return {int(row["id"]): row["active_revision_id"] for row in rows}


def _media_url(media_id: int, endpoint: str, active_revision_id: int | None) -> str:
    base = f"/api/v1/media/{media_id}/{endpoint}"
    if active_revision_id is not None:
        return f"{base}?revision={active_revision_id}"
    return base


@collections_blueprint.get("/api/v1/collection-presets")
def list_collection_presets():
    connection = get_database()
    rows = connection.execute("SELECT * FROM collection_presets ORDER BY name COLLATE NOCASE").fetchall()
    tags_by_preset: dict[int, list] = {}
    if rows:
        preset_ids = [int(row["id"]) for row in rows]
        placeholders = ",".join("?" for _ in preset_ids)
        for tag_row in connection.execute(
            f"SELECT preset_id, tag, disposition FROM collection_preset_tags "
            f"WHERE preset_id IN ({placeholders}) ORDER BY preset_id, disposition, tag",
            preset_ids,
        ).fetchall():
            tags_by_preset.setdefault(int(tag_row["preset_id"]), []).append(tag_row)
    return jsonify({
        "items": [
            _preset_json(connection, row, tags_by_preset.get(int(row["id"]), ()))
            for row in rows
        ]
    })


@collections_blueprint.post("/api/v1/collection-presets")
def create_collection_preset():
    return _save_preset(None)


@collections_blueprint.put("/api/v1/collection-presets/<int:preset_id>")
def update_collection_preset(preset_id: int):
    return _save_preset(preset_id)


@collections_blueprint.delete("/api/v1/collection-presets/<int:preset_id>")
def delete_collection_preset(preset_id: int):
    cursor = get_database().execute("DELETE FROM collection_presets WHERE id=?", (preset_id,))
    get_database().commit()
    if cursor.rowcount == 0:
        return _error("collections.preset_not_found", "Preset was not found.", 404)
    return "", 204


@collections_blueprint.get("/api/v1/collections/<int:collection_id>")
def get_collection(collection_id: int):
    connection = get_database()
    collection = connection.execute("SELECT * FROM collections WHERE id=?", (collection_id,)).fetchone()
    if collection is None:
        return _error("collections.not_found", "Collection was not found.", 404)
    rows = connection.execute(
        "SELECT member.position, item.id, item.media_type, item.source_url, item.file_source_url, item.author, item.domain, "
        "item.width, item.height, item.file_size, item.active_revision_id FROM collection_items member "
        "JOIN media_items item ON item.id=member.media_item_id "
        "WHERE member.collection_id=? AND item.deleted_at IS NULL ORDER BY member.position", (collection_id,)
    ).fetchall()
    return jsonify({
        "id": collection["id"], "name": collection["name"],
        "jiggie_url": collection["jiggie_url"],
        "created_at": collection["created_at"], "updated_at": collection["updated_at"],
        "preset": {"id": collection["preset_id"], "name": collection["preset_name"], "query": collection["preset_query"], "requested_count": collection["preset_requested_count"]} if collection["preset_name"] else None,
        "included_tags": [r[0] for r in connection.execute("SELECT tag FROM collection_tags WHERE collection_id=? AND disposition='include' ORDER BY tag", (collection_id,))],
        "excluded_tags": [r[0] for r in connection.execute("SELECT tag FROM collection_tags WHERE collection_id=? AND disposition='exclude' ORDER BY tag", (collection_id,))],
        "items": [{**dict(row),
            "content_url": f"/api/v1/media/{row['id']}/content?revision={row['active_revision_id'] or 0}",
            "thumbnail_url": f"/api/v1/media/{row['id']}/thumbnail?revision={row['active_revision_id'] or 0}",
            "library_url": f"/library?id={row['id']}",
        } for row in rows],
    })


@collections_blueprint.patch("/api/v1/collections/<int:collection_id>")
def rename_collection(collection_id: int):
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict) or not payload:
        return _error("collections.invalid_update", "A non-empty JSON object is required.", 400)
    if any(key not in {"name", "jiggie_url"} for key in payload):
        return _error("collections.invalid_update", "The update contains an unknown field.", 400)
    assignments = []
    parameters = []
    if "name" in payload:
        name = payload["name"].strip() if isinstance(payload["name"], str) else ""
        if not name or len(name) > 120:
            return _error("collections.invalid_name", "Collection name is invalid.", 400)
        assignments.append("name=?")
        parameters.append(name)
    if "jiggie_url" in payload:
        jiggie_url = payload["jiggie_url"].strip() if isinstance(payload["jiggie_url"], str) else ""
        if jiggie_url:
            parsed = urlsplit(jiggie_url)
            if parsed.scheme not in {"http", "https"} or not parsed.hostname or len(jiggie_url) > 2000:
                return _error("collections.invalid_jiggie_url", "Jiggie URL is invalid.", 400)
        assignments.append("jiggie_url=?")
        parameters.append(jiggie_url or None)
    try:
        cursor = get_database().execute(
            f"UPDATE collections SET {', '.join(assignments)}, updated_at=CURRENT_TIMESTAMP WHERE id=?",
            (*parameters, collection_id),
        )
        get_database().commit()
    except IntegrityError:
        return _error("collections.name_exists", "Collection name already exists.", 409)
    if cursor.rowcount == 0:
        return _error("collections.not_found", "Collection was not found.", 404)
    collection = get_database().execute(
        "SELECT id, name, jiggie_url, created_at, updated_at FROM collections WHERE id=?",
        (collection_id,),
    ).fetchone()
    return jsonify(dict(collection))


@collections_blueprint.delete("/api/v1/collections/<int:collection_id>")
def delete_collection(collection_id: int):
    cursor = get_database().execute("DELETE FROM collections WHERE id=?", (collection_id,))
    get_database().commit()
    if cursor.rowcount == 0:
        return _error("collections.not_found", "Collection was not found.", 404)
    return "", 204


@collections_blueprint.put("/api/v1/collections/<int:collection_id>/items")
def set_collection_items(collection_id: int):
    payload = request.get_json(silent=True)
    media_ids = payload.get("media_item_ids") if isinstance(payload, dict) else None
    if not isinstance(media_ids, list) or not all(isinstance(value, int) for value in media_ids):
        return _error("collections.invalid_items", "media_item_ids must be an integer array.", 400)
    try:
        replace_collection_items(get_database(), collection_id, media_ids, current_app.config["JIFFLE_SETTINGS"])
    except CollectionFailure as error:
        return _collection_error(error)
    return jsonify({"collection_id": collection_id, "item_count": len(media_ids)})


@collections_blueprint.get("/api/v1/collections/<int:collection_id>/export-preview")
def get_export_preview(collection_id: int):
    settings: Settings = current_app.config["JIFFLE_SETTINGS"]
    try:
        preview = preview_export(get_database(), settings, collection_id)
    except CollectionFailure as error:
        return _collection_error(error)
    from jiffle.features.crop_editor.review import blocked_media
    member_ids = [row[0] for row in get_database().execute("SELECT media_item_id FROM collection_items WHERE collection_id=?", (collection_id,))]
    blocked = blocked_media(get_database(), member_ids) if settings.crop_review_enabled else []
    return jsonify({
        "blocked_media": blocked,
        "item_count": preview.item_count, "total_size": preview.total_size,
        "author_counts": preview.author_counts, "violations": list(preview.violations),
        "warnings": list(preview.warnings),
        "can_export": not preview.violations,
    })


@collections_blueprint.post("/api/v1/collections/<int:collection_id>/export-jobs")
def start_export(collection_id: int):
    connection = get_database()
    try:
        job_id = create_export_job(connection, collection_id)
    except CollectionFailure as error:
        return _collection_error(error)
    settings: Settings = current_app.config["JIFFLE_SETTINGS"]
    arguments = (settings.database_path, settings, job_id, collection_id)
    if settings.run_jobs_inline:
        run_export_job(*arguments)
    else:
        Thread(target=run_export_job, args=arguments, daemon=True).start()
    return jsonify({"job_id": job_id, "status_url": f"/api/v1/jobs/{job_id}"}), 202


@collections_blueprint.get("/api/v1/collections/<int:collection_id>/export-archive")
def download_export_archive(collection_id: int):
    """Stream the exported collection to the browser as a ZIP archive.

    The selection, conversions, and size limits are identical to the folder
    export; only the delivery changes, so a collection can be pulled from the
    NAS to any device without reaching into the container filesystem.
    """
    settings: Settings = current_app.config["JIFFLE_SETTINGS"]
    connection = get_database()
    staging = None
    try:
        staging = export_staging_directory(settings, f"download-{collection_id}")
        collection, _preview, _items = export_collection_directory(
            connection, settings, collection_id, staging
        )
    except CollectionFailure as error:
        if staging is not None:
            shutil.rmtree(staging, ignore_errors=True)
        return _collection_error(error)
    except Exception:
        if staging is not None:
            shutil.rmtree(staging, ignore_errors=True)
        raise
    filename = export_archive_filename(collection["name"])
    response = Response(
        iter_export_archive(staging, export_archive_prefix(collection["name"])),
        mimetype="application/zip",
    )
    response.call_on_close(lambda: shutil.rmtree(staging, ignore_errors=True))
    response.headers["Content-Disposition"] = _archive_disposition(filename)
    response.headers["Cache-Control"] = "no-store"
    return response


@collections_blueprint.get("/api/v1/export-runs")
def list_export_runs():
    rows = get_database().execute(
        "SELECT run.* FROM export_runs run ORDER BY run.id DESC"
    ).fetchall()
    return jsonify({"items": [dict(row) for row in rows]})


@collections_blueprint.get("/api/v1/archived-exports")
def list_archived_exports():
    rows = get_database().execute(
        "SELECT archive.*, COUNT(item.media_item_id) AS mapped_item_count "
        "FROM archived_exports archive LEFT JOIN archived_export_items item "
        "ON item.export_id=archive.id GROUP BY archive.id "
        "ORDER BY COALESCE(archive.exported_at, archive.created_at) DESC, archive.id DESC"
    ).fetchall()
    return jsonify({"items": [dict(row) for row in rows]})


@collections_blueprint.get("/api/v1/archived-exports/<int:export_id>")
def get_archived_export(export_id: int):
    connection = get_database()
    archive = connection.execute(
        "SELECT * FROM archived_exports WHERE id=?", (export_id,)
    ).fetchone()
    if archive is None:
        return _error("exports.archive_not_found", "Archived export was not found.", 404)
    rows = connection.execute(
        "SELECT member.position, media.id, media.media_type, media.source_url, media.author, media.domain, "
        "media.width, media.height, media.file_size "
        "FROM archived_export_items member JOIN media_items media "
        "ON media.id=member.media_item_id WHERE member.export_id=? ORDER BY member.position",
        (export_id,),
    ).fetchall()
    return jsonify({
        **dict(archive),
        "items": [{
            **dict(row),
            "content_url": f"/api/v1/media/{row['id']}/content",
            "thumbnail_url": f"/api/v1/media/{row['id']}/thumbnail",
        } for row in rows],
    })


def _collection_error(error):
    if error.code in {"collections.not_found", "collections.preset_not_found"}:
        status = 404
    elif error.code in {"collections.duplicate_item", "collections.crop_review_required"}:
        status = 409
    else:
        status = 400
    return jsonify({"error": {"code": error.code, "message": error.message, "details": error.details}}), status


def _validate_composition(
    connection,
    media_ids,
    included_tags,
    excluded_tags,
    aliases=None,
    query: str = "",
    extra_filters: CollectionFilters | None = None,
):
    if len(media_ids) != len(set(media_ids)):
        raise CollectionFailure("collections.duplicate_item", "A collection cannot contain an item twice.")
    if not media_ids:
        return
    if aliases is None:
        aliases = build_tag_alias_map(connection)
    included_values = tuple(expand_tag_aliases(tag, aliases) for tag in included_tags)
    excluded_values = tuple(expand_tag_aliases(tag, aliases) for tag in excluded_tags)
    included_modes, excluded_modes = parse_collection_tag_modes(query)
    default_mode = (
        getattr(current_app.config.get("JIFFLE_SETTINGS"), "search_default_mode", "contains")
        if has_app_context()
        else "contains"
    )
    included_modes = tuple(mode or default_mode for mode in included_modes)
    excluded_modes = tuple(mode or default_mode for mode in excluded_modes)
    placeholders = ",".join("?" for _ in media_ids)
    found_ids = {
        int(row[0])
        for row in connection.execute(
            f"SELECT id FROM media_items WHERE id IN ({placeholders}) AND deleted_at IS NULL",
            media_ids,
        ).fetchall()
    }
    tags_by_media_id: dict[int, set[str]] = {}
    for row in connection.execute(
        f"SELECT media_item_id, tag FROM media_tags WHERE media_item_id IN ({placeholders})",
        media_ids,
    ).fetchall():
        tags_by_media_id.setdefault(int(row[0]), set()).add(str(row[1]).lower())

    filters = extra_filters if extra_filters is not None else parse_collection_filters(query)
    filter_matched_ids: set[int] | None = None
    if filters.has_constraints:
        op_clauses, op_params = _operator_filter_clauses(connection, filters)
        if op_clauses:
            filter_matched_ids = {
                int(row[0])
                for row in connection.execute(
                    f"SELECT item.id FROM media_items item "
                    f"WHERE item.id IN ({placeholders}) AND item.deleted_at IS NULL "
                    f"AND {' AND '.join(op_clauses)}",
                    (*media_ids, *op_params),
                ).fetchall()
            }

    for media_id in media_ids:
        if int(media_id) not in found_ids:
            raise CollectionFailure("collections.media_not_found", "One or more media items were not found.")
        tags = tags_by_media_id.get(int(media_id), set())
        if any(
            not collection_tag_matches(values, tags, included_modes[index] if index < len(included_modes) else default_mode)
            for index, values in enumerate(included_values)
        ) or any(
            collection_tag_matches(values, tags, excluded_modes[index] if index < len(excluded_modes) else default_mode)
            for index, values in enumerate(excluded_values)
        ):
            raise CollectionFailure(
                "collections.composition_stale", "One or more items no longer match the collection tags."
            )
        if filter_matched_ids is not None and int(media_id) not in filter_matched_ids:
            raise CollectionFailure(
                "collections.composition_stale", "One or more items no longer match the collection tags."
            )


def _preset_json(connection, row, tags=None):
    if tags is None:
        tags = connection.execute(
            "SELECT tag, disposition FROM collection_preset_tags WHERE preset_id=? "
            "ORDER BY disposition, tag", (row["id"],)
        ).fetchall()
    return {
        "id": row["id"], "name": row["name"],
        "requested_count": row["requested_count"],
        "query": " ".join(([tag["tag"] for tag in tags if tag["disposition"] == "include"] + [f'-{tag["tag"]}' for tag in tags if tag["disposition"] == "exclude"])),
    }


def _save_preset(preset_id):
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return _error("collections.invalid_request", "A JSON object is required.", 400)
    name = payload.get("name", "").strip() if isinstance(payload.get("name"), str) else ""
    count = payload.get("requested_count")
    try:
        included, excluded = parse_collection_query(payload.get("query", ""))
        included = normalize_tags(list(included))
        excluded = normalize_tags(list(excluded))
        if not name or len(name) > 120:
            raise CollectionFailure("collections.invalid_name", "Preset name is invalid.")
        if not included:
            raise CollectionFailure("collections.tags_required", "At least one included tag is required.")
        if not isinstance(count, int) or isinstance(count, bool) or not 1 <= count <= 1000:
            raise CollectionFailure("collections.invalid_count", "Requested count must be from 1 to 1000.")
        connection = get_database()
        if preset_id is None:
            cursor = connection.execute(
                "INSERT INTO collection_presets (name, requested_count) VALUES (?, ?)", (name, count)
            )
            preset_id = int(cursor.lastrowid)
        else:
            cursor = connection.execute(
                "UPDATE collection_presets SET name=?, requested_count=?, updated_at=CURRENT_TIMESTAMP WHERE id=?",
                (name, count, preset_id),
            )
            if cursor.rowcount == 0:
                raise CollectionFailure("collections.preset_not_found", "Preset was not found.")
            connection.execute("DELETE FROM collection_preset_tags WHERE preset_id=?", (preset_id,))
        connection.executemany(
            "INSERT INTO collection_preset_tags (preset_id, tag, disposition) VALUES (?, ?, ?)",
            ((preset_id, tag, disposition) for disposition, values in
             (("include", included), ("exclude", excluded)) for tag in values),
        )
        connection.commit()
    except IntegrityError:
        get_database().rollback()
        return _error("collections.preset_name_exists", "Preset name already exists.", 409)
    except CollectionFailure as error:
        get_database().rollback()
        return _collection_error(error)
    row = get_database().execute("SELECT * FROM collection_presets WHERE id=?", (preset_id,)).fetchone()
    return jsonify(_preset_json(get_database(), row)), 201 if request.method == "POST" else 200


def _error(code, message, status):
    return jsonify({"error": {"code": code, "message": message, "details": {}}}), status


def _archive_disposition(filename: str) -> str:
    """Build a Content-Disposition header that keeps non-ASCII names intact."""
    fallback = "".join(
        character if character.isascii() and character not in '"\\' else "_"
        for character in filename
    ) or "collection.zip"
    return f"attachment; filename=\"{fallback}\"; filename*=UTF-8''{quote(filename, safe='')}"


@collections_blueprint.post("/api/v1/collection-previews/validate")
def validate_collection_preview():
    """Refresh the exact selection, without running the random picker."""
    payload = request.get_json(silent=True) or {}
    ids = payload.get("media_item_ids")
    if not isinstance(ids, list) or len(ids) > 1000 or not all(type(value) is int and value > 0 for value in ids):
        return _error("collections.invalid_items", "Expected up to 1000 media IDs.", 400)
    try:
        raw_query = payload.get("query", "")
        included, excluded = parse_collection_query(raw_query)
        extra_filters = parse_collection_filters(raw_query)
    except CollectionFailure as error:
        return _collection_error(error)
    connection = get_database()
    settings = current_app.config["JIFFLE_SETTINGS"]
    aliases = build_tag_alias_map(connection) if ids else {}
    included_values = tuple(expand_tag_aliases(tag, aliases) for tag in included)
    excluded_values = tuple(expand_tag_aliases(tag, aliases) for tag in excluded)
    included_modes, excluded_modes = parse_collection_tag_modes(raw_query)
    default_mode = getattr(settings, "search_default_mode", "contains")
    included_modes = tuple(mode or default_mode for mode in included_modes)
    excluded_modes = tuple(mode or default_mode for mode in excluded_modes)
    rows_by_id = {}
    tags_by_media_id: dict[int, set[str]] = {}
    crop_blocked_ids: set[int] = set()
    filter_matched_ids: set[int] | None = None
    if ids:
        unique_ids = list(dict.fromkeys(ids))
        placeholders = ",".join("?" for _ in unique_ids)
        for row in connection.execute(
            "SELECT m.*, (SELECT COUNT(*) FROM collection_items c WHERE c.media_item_id=m.id) usage_count, "
            "(SELECT MAX(added_at) FROM collection_items c WHERE c.media_item_id=m.id) last_used_at "
            f"FROM media_items m WHERE m.id IN ({placeholders}) AND m.deleted_at IS NULL",
            unique_ids,
        ).fetchall():
            rows_by_id[int(row["id"])] = row
        for tag_row in connection.execute(
            f"SELECT media_item_id, tag FROM media_tags WHERE media_item_id IN ({placeholders})",
            unique_ids,
        ).fetchall():
            tags_by_media_id.setdefault(int(tag_row[0]), set()).add(str(tag_row[1]).lower())
        if extra_filters.has_constraints:
            op_clauses, op_params = _operator_filter_clauses(connection, extra_filters)
            if op_clauses:
                filter_matched_ids = {
                    int(r[0])
                    for r in connection.execute(
                        f"SELECT item.id FROM media_items item "
                        f"WHERE item.id IN ({placeholders}) AND item.deleted_at IS NULL "
                        f"AND {' AND '.join(op_clauses)}",
                        (*unique_ids, *op_params),
                    ).fetchall()
                }
        try:
            ensure_crop_eligible(connection, settings, unique_ids)
        except CollectionFailure as error:
            crop_blocked_ids = {int(value) for value in error.details.get("media_ids", ())}
    items, issues = [], []
    for media_id in ids:
        row = rows_by_id.get(media_id)
        reason = None
        if row is None:
            reason = "This file is no longer in the library."
        else:
            tags = tags_by_media_id.get(media_id, set())
            if (
                any(
                    not collection_tag_matches(values, tags, included_modes[index] if index < len(included_modes) else default_mode)
                    for index, values in enumerate(included_values)
                )
                or any(
                    collection_tag_matches(values, tags, excluded_modes[index] if index < len(excluded_modes) else default_mode)
                    for index, values in enumerate(excluded_values)
                )
                or (filter_matched_ids is not None and media_id not in filter_matched_ids)
            ):
                reason = "One or more items no longer match the collection tags."
            elif media_id in crop_blocked_ids:
                reason = (
                    f"Crop review required for media #{media_id}. "
                    "Apply a crop or confirm No crop needed in Editor."
                )
            if settings.trim_block_unreviewed_export and row["trim_review_status"] == "pending" and row["derived_from_media_id"] is None:
                reason = "This clip still needs trim review."
        if reason:
            issues.append({"media_id": media_id, "message": reason})
        items.append({
            "id": media_id, "author": row["author"] if row else None,
            "media_type": row["media_type"] if row else "image",
            "usage_count": row["usage_count"] if row else 0,
            "last_used_at": row["last_used_at"] if row else None,
            "thumbnail_url": f"/api/v1/media/{media_id}/thumbnail?revision={(row['active_revision_id'] or 0) if row else 0}",
            "content_url": f"/api/v1/media/{media_id}/content",
            "issue": reason,
        })
    complete = type(payload.get("requested_count")) is int and len(ids) == payload["requested_count"] and len(set(ids)) == len(ids)
    return jsonify({"items": items, "issues": issues, "can_save": bool(complete and not issues)})
