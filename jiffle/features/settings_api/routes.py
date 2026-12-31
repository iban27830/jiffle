from dataclasses import replace
import json
import os
from pathlib import Path
import platform
from flask import Blueprint, current_app, jsonify, request
import requests

from jiffle.configuration.settings import (
    Settings,
    collection_export_mode_value,
    search_default_mode_value,
    default_storage_paths,
    persist_settings,
)
from jiffle.configuration.credentials import absorb_pasted_credentials
from jiffle.features.background_editor.runtime import (
    clear_runtime_cache,
    preferred_device_name,
    preferred_model_name,
    validate_huggingface_token,
)
from jiffle.features.background_editor.workflow import (
    BackgroundFailure,
    background_device_value,
    background_model_value,
)
from jiffle.features.imports.source_adapters.registry import (
    build_saucenao_provider,
    build_source_providers,
)
from jiffle.infrastructure.database.connection import get_database
from jiffle.features.imports.source_adapters.danbooru import SourceProviderFailure

settings_blueprint = Blueprint("settings_api", __name__)


@settings_blueprint.get("/api/v1/settings")
def get_settings():
    settings: Settings = current_app.config["JIFFLE_SETTINGS"]
    return jsonify(_public_settings(settings))


@settings_blueprint.patch("/api/v1/settings")
@settings_blueprint.put("/api/v1/settings")
def update_settings():
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return _error("settings.invalid_request", "A JSON object is required.", 400)
    allowed = {
        "media_path", "thumbnail_path", "import_staging_path", "export_path",
        "collection_export_mode",
        "search_default_mode",
        "max_items_per_author", "max_image_export_size_bytes",
        "max_video_export_size_bytes", "export_format_rules", "block_previously_deleted",
        "crop_review_enabled",
        "trim_review_enabled",
        "trim_block_unreviewed_export",
        "crop_vision_url", "crop_vision_key", "crop_vision_model", "crop_vision_format",
        "crop_min_area_percent", "crop_padding_percent", "crop_background_tolerance", "crop_selected_analysis",
        "background_model", "background_device",
        "huggingface_token",
        "danbooru_login", "danbooru_api_key", "e621_login", "e621_api_key",
        "gelbooru_user_id", "gelbooru_api_key", "rule34_user_id", "rule34_api_key",
        "furaffinity_cookie_a", "furaffinity_cookie_b", "saucenao_api_key",
    }
    if any(key not in allowed for key in payload):
        return _error("settings.unknown_field", "The request contains an unknown field.", 400)
    current: Settings = current_app.config["JIFFLE_SETTINGS"]
    try:
        updated = _validated_update(current, payload)
        persist_settings(updated)
    except (TypeError, ValueError) as error:
        return _error("settings.invalid_value", str(error), 400)
    except OSError:
        return _error("settings.write_failed", "Settings could not be saved.", 500)
    current_app.config["JIFFLE_SETTINGS"] = updated
    if updated.trim_review_enabled and not current.trim_review_enabled:
        # Turning the review gate on queues every existing video/animation, so
        # the first pass runs as a background job instead of blocking the save.
        try:
            from jiffle.features.trim_editor.workflow import (
                create_review_scan_job,
                start_review_scan,
            )

            scan_job_id = create_review_scan_job(get_database(), updated)
            start_review_scan(updated, scan_job_id)
        except Exception:
            current_app.logger.exception("Could not start the trim review scan")
    if (
        updated.background_model != current.background_model
        or updated.background_device != current.background_device
    ):
        clear_runtime_cache()
    if not current_app.config["JIFFLE_CUSTOM_SOURCE_PROVIDERS"]:
        current_app.config["JIFFLE_SOURCE_PROVIDERS"] = build_source_providers(updated)
    from jiffle.features.imports.universal_import import sync_search_signature
    signature, signature_changed = sync_search_signature(
        updated, current_app.config["JIFFLE_SOURCE_PROVIDERS"]
    )
    current_app.config["JIFFLE_SEARCH_SIGNATURE"] = signature
    current_app.config["JIFFLE_SEARCH_SIGNATURE_CHANGED"] = signature_changed
    return jsonify(_public_settings(updated))


@settings_blueprint.post("/api/v1/settings/huggingface/test")
def test_huggingface_access():
    payload = request.get_json(silent=True)
    if payload is None:
        payload = {}
    if not isinstance(payload, dict):
        return _error("settings.invalid_request", "A JSON object is required.", 400)
    if any(key != "token" for key in payload):
        return _error("settings.unknown_field", "The request contains an unknown field.", 400)

    settings: Settings = current_app.config["JIFFLE_SETTINGS"]
    try:
        token = settings.huggingface_token
        if "token" in payload:
            token = _validated_update(
                settings, {"huggingface_token": payload["token"]}
            ).huggingface_token
        account = validate_huggingface_token(
            token,
            preferred_model_name(
                settings.background_model, settings.background_device
            ),
        )
    except (TypeError, ValueError) as error:
        return _error("settings.invalid_value", str(error), 400)
    except BackgroundFailure as error:
        statuses = {
            "background.huggingface_token_required": 400,
            "background.huggingface_token_invalid": 401,
            "background.huggingface_access_denied": 403,
            "background.huggingface_unavailable": 503,
        }
        return _error(error.code, error.message, statuses.get(error.code, 503))
    return jsonify({
        "status": "ok",
        "model": preferred_model_name(
            settings.background_model, settings.background_device
        ),
        "device": preferred_device_name(settings.background_device),
        "account": account,
    })


@settings_blueprint.post("/api/v1/settings/choose-directory")
def choose_directory():
    payload = request.get_json(silent=True) or {}
    initial_path = payload.get("initial_path")
    if initial_path is not None and not isinstance(initial_path, str):
        return _error("settings.invalid_path", "initial_path must be a string.", 400)
    if (
        os.environ.get("DATA_DIR")
        or os.environ.get("JIFFLE_NO_AUTO_INSTALL") == "1"
        or os.environ.get("JIFFLE_DISABLE_DIRECTORY_PICKER") == "1"
    ):
        return _error(
            "settings.directory_picker_unavailable",
            "A native directory picker is not available on this server.",
            501,
        )
    if platform.system() == "Android":
        return _error(
            "settings.directory_picker_unavailable",
            "Android browsers cannot provide an absolute server filesystem path.",
            501,
        )
    try:
        import tkinter
        from tkinter import filedialog
    except ImportError:
        return _error(
            "settings.directory_picker_unavailable",
            "A native directory picker is not available on this system.",
            501,
        )
    root = None
    try:
        root = tkinter.Tk()
        root.withdraw()
        root.attributes("-topmost", True)
        selected = filedialog.askdirectory(
            parent=root,
            initialdir=initial_path if initial_path and Path(initial_path).is_dir() else None,
            mustexist=True,
        )
    except (tkinter.TclError, OSError):
        return _error(
            "settings.directory_picker_unavailable",
            "A native directory picker is not available on this system.",
            501,
        )
    finally:
        if root is not None:
            root.destroy()
    return jsonify({"path": str(Path(selected).resolve()) if selected else None})


@settings_blueprint.post("/api/v1/settings/source-providers/<provider_name>/test")
def test_source_provider(provider_name: str):
    provider = next((item for item in current_app.config["JIFFLE_SOURCE_PROVIDERS"] if item.provider_name == provider_name), None)
    if provider is None and provider_name == "saucenao":
        provider = build_saucenao_provider(current_app.config["JIFFLE_SETTINGS"])
    if provider is None:
        return _error("providers.not_found", "Source provider was not found.", 404)
    try:
        provider.check_connection()
    except SourceProviderFailure as error:
        return _error(error.code, error.message, 502)
    except (requests.RequestException, ValueError, AttributeError):
        return _error("providers.connection_failed", "The source provider could not be authenticated.", 502)
    payload = {"status": "ok", "provider": provider.provider_name}
    # A successful metadata check does not prove the account can run the
    # authenticated reverse search, so the answer names each capability.
    if not getattr(provider, "supports_reverse_search", True):
        payload["reverse_search"] = "not_supported"
    elif getattr(provider, "reverse_search_requires_auth", False):
        readiness = getattr(provider, "reverse_search_readiness", None)
        ready, missing = readiness() if callable(readiness) else (False, ["login", "api_key"])
        payload["reverse_search"] = "ready" if ready else "needs_credentials"
        if missing:
            payload["missing_credentials"] = list(missing)
    else:
        payload["reverse_search"] = "ready"
    return jsonify(payload)


@settings_blueprint.post("/api/v1/settings/furaffinity/open-login")
def open_furaffinity_login():
    # Compatibility endpoint: only the user's browser should open external pages.
    return jsonify({"status": "link", "url": "https://www.furaffinity.net/login/"})


@settings_blueprint.get("/api/v1/history")
def list_history():
    try:
        limit = int(request.args.get("limit", 50))
        offset = int(request.args.get("offset", 0))
    except ValueError:
        return _error("history.invalid_query", "Pagination values must be integers.", 400)
    if not 1 <= limit <= 200 or offset < 0:
        return _error("history.invalid_query", "Pagination is outside its valid range.", 400)
    event_type = request.args.get("event_type")
    entity_type = request.args.get("entity_type")
    clauses = []
    parameters = []
    if event_type:
        clauses.append("event_type=?")
        parameters.append(event_type)
    if entity_type:
        clauses.append("entity_type=?")
        parameters.append(entity_type)
        if entity_type == "background_job":
            clauses.append(
                "entity_id IN (SELECT id FROM background_jobs WHERE parent_job_id IS NULL)"
            )
    where = "WHERE " + " AND ".join(clauses) if clauses else ""
    connection = get_database()
    if entity_type in (None, "background_job"):
        stale_pending = connection.execute(
            "SELECT h.id, h.entity_id, j.status, j.result_json "
            "FROM operation_history h LEFT JOIN background_jobs j ON j.id=h.entity_id "
            "WHERE h.entity_type='background_job' AND h.event_type='import.pending' "
            "AND (j.id IS NULL OR j.status NOT IN ('pending', 'running'))"
        ).fetchall()
        if stale_pending:
            for stale in stale_pending:
                outcome_event = "import.failed"
                if stale["status"] == "completed" and stale["result_json"]:
                    try:
                        outcome_val = json.loads(stale["result_json"]).get("outcome")
                        if outcome_val in {"accepted", "duplicate", "review", "rejected", "failed"}:
                            outcome_event = f"import.{outcome_val}"
                    except Exception:
                        outcome_event = "import.accepted"
                connection.execute(
                    "UPDATE operation_history SET event_type=? WHERE id=?",
                    (outcome_event, stale["id"]),
                )
            connection.commit()
    total = connection.execute(
        f"SELECT COUNT(*) FROM operation_history {where}", parameters
    ).fetchone()[0]
    rows = connection.execute(
        f"SELECT * FROM operation_history {where} ORDER BY id DESC LIMIT ? OFFSET ?",
        (*parameters, limit, offset),
    ).fetchall()
    return jsonify({
        "items": [dict(row) for row in rows],
        "page": {"total": total, "limit": limit, "offset": offset},
    })


@settings_blueprint.post("/api/v1/maintenance/thumbnail-cache/clear")
def clear_thumbnail_cache():
    settings: Settings = current_app.config["JIFFLE_SETTINGS"]
    root = settings.thumbnail_path.resolve()
    removed = 0
    if root.is_dir():
        for path in root.iterdir():
            if path.is_file() and path.suffix.lower() in {".jpg", ".jpeg", ".png"}:
                path.unlink()
                removed += 1
    return jsonify({"removed": removed})


def _validated_update(settings, payload):
    values = dict(payload)
    # Account pages hand out one credential line (``&api_key=...&user_id=...``).
    # Split it into the individual fields so a pasted line just works.
    absorb_pasted_credentials(values)
    for field in ("media_path", "thumbnail_path", "import_staging_path", "export_path"):
        if field not in values:
            continue
        value = values[field]
        if value is None or (isinstance(value, str) and not value.strip()):
            defaults = default_storage_paths(settings.configuration_path.parent)
            values[field] = defaults[field]
        elif not isinstance(value, str):
            raise ValueError(f"{field} must be a path or empty.")
        else:
            values[field] = Path(value.strip()).expanduser().resolve()
    if "max_items_per_author" in values:
        value = values["max_items_per_author"]
        if not isinstance(value, int) or isinstance(value, bool) or not 0 <= value <= 1000:
            raise ValueError("max_items_per_author must be an integer from 0 to 1000.")
    for field in ("max_image_export_size_bytes", "max_video_export_size_bytes"):
        if field not in values:
            continue
        value = values[field]
        if not isinstance(value, int) or isinstance(value, bool) or value < 1:
            raise ValueError(f"{field} must be a positive integer.")
    if "export_format_rules" in values:
        rules = values["export_format_rules"]
        if not isinstance(rules, dict):
            raise ValueError("export_format_rules must be an object.")
        allowed_sources = {"jpg", "jpeg", "png", "gif", "webp", "mp4", "webm"}
        allowed_targets = {"jpg", "png", "webp", "mp4"}
        normalized = []
        for source, target in rules.items():
            if not isinstance(source, str) or not isinstance(target, str):
                raise ValueError("Export format rules must contain string formats.")
            source = source.strip().lower().lstrip(".")
            target = target.strip().lower().lstrip(".")
            if source not in allowed_sources or target not in allowed_targets:
                raise ValueError("An export format rule contains an unsupported format.")
            if target == "mp4" and source not in {"gif", "mp4", "webm"}:
                raise ValueError("Only GIF and video formats can be converted to MP4.")
            if source in {"mp4", "webm"} and target != "mp4":
                raise ValueError("Video formats can only be converted to MP4.")
            normalized.append((source, target))
        values["export_format_rules"] = tuple(normalized)
    if "block_previously_deleted" in values and not isinstance(
        values["block_previously_deleted"], bool
    ):
        raise ValueError("block_previously_deleted must be boolean.")
    if "crop_review_enabled" in values and not isinstance(values["crop_review_enabled"], bool):
        raise ValueError("crop_review_enabled must be boolean.")
    if "trim_review_enabled" in values and not isinstance(
        values["trim_review_enabled"], bool
    ):
        raise ValueError("trim_review_enabled must be boolean.")
    if "trim_block_unreviewed_export" in values and not isinstance(
        values["trim_block_unreviewed_export"], bool
    ):
        raise ValueError("trim_block_unreviewed_export must be boolean.")
    if "collection_export_mode" in values:
        values["collection_export_mode"] = collection_export_mode_value(
            values["collection_export_mode"]
        )
    if "search_default_mode" in values:
        values["search_default_mode"] = search_default_mode_value(
            values["search_default_mode"]
        )
    if "crop_vision_format" in values and values["crop_vision_format"] not in {"openai", "gemini"}:
        raise ValueError("crop_vision_format must be openai or gemini.")
    if "crop_selected_analysis" in values and values["crop_selected_analysis"] not in {"local", "vision"}:
        raise ValueError("crop_selected_analysis must be local or vision.")
    if "background_model" in values:
        values["background_model"] = background_model_value(values["background_model"])
    if "background_device" in values:
        values["background_device"] = background_device_value(values["background_device"])
    if "crop_min_area_percent" in values:
        value=values["crop_min_area_percent"]
        if not isinstance(value,(int,float)) or isinstance(value,bool) or not 1<=value<=50:raise ValueError("crop_min_area_percent must be from 1 to 50.")
    if "crop_padding_percent" in values:
        value=values["crop_padding_percent"]
        if not isinstance(value,(int,float)) or isinstance(value,bool) or not 0<=value<=10:raise ValueError("crop_padding_percent must be from 0 to 10.")
    if "crop_background_tolerance" in values:
        value=values["crop_background_tolerance"]
        if not isinstance(value,int) or isinstance(value,bool) or not 5<=value<=40:raise ValueError("crop_background_tolerance must be from 5 to 40.")
    if "huggingface_token" in values:
        token = values["huggingface_token"]
        if token is None or (isinstance(token, str) and not token.strip()):
            values["huggingface_token"] = None
        elif not isinstance(token, str):
            raise ValueError("huggingface_token must be a string or null.")
        else:
            token = token.strip()
            if len(token) > 512 or any(character.isspace() for character in token):
                raise ValueError("huggingface_token is not a valid access token.")
            values["huggingface_token"] = token
    for field in (
        "crop_vision_url", "crop_vision_key", "crop_vision_model", "danbooru_login",
        "danbooru_api_key", "e621_login", "e621_api_key", "gelbooru_user_id",
        "gelbooru_api_key", "rule34_user_id", "rule34_api_key",
        "furaffinity_cookie_a", "furaffinity_cookie_b", "saucenao_api_key",
    ):
        if field in values and values[field] is not None and not isinstance(values[field], str):
            raise ValueError(f"{field} must be a string or null.")
    if "saucenao_api_key" in values and isinstance(values["saucenao_api_key"], str):
        values["saucenao_api_key"] = values["saucenao_api_key"].strip() or None
    return replace(settings, **values)


def _public_settings(settings):
    return {
        "media_path": str(settings.media_path),
        "thumbnail_path": str(settings.thumbnail_path),
        "import_staging_path": str(settings.resolved_import_staging_path),
        "export_path": str(settings.resolved_export_path),
        "collection_export_mode": settings.collection_export_mode,
        "search_default_mode": settings.search_default_mode,
        "max_items_per_author": settings.max_items_per_author,
        "max_image_export_size_bytes": settings.max_image_export_size_bytes,
        "max_video_export_size_bytes": settings.max_video_export_size_bytes,
        "export_format_rules": dict(settings.export_format_rules),
        "block_previously_deleted": settings.block_previously_deleted,
        "crop_review_enabled": settings.crop_review_enabled,
        "trim_review_enabled": settings.trim_review_enabled,
        "trim_block_unreviewed_export": settings.trim_block_unreviewed_export,
        "crop_vision_url": settings.crop_vision_url,
        "crop_vision_model": settings.crop_vision_model,
        "crop_vision_format": settings.crop_vision_format,
        "crop_vision_key_configured": bool(settings.crop_vision_key),
        "crop_min_area_percent": settings.crop_min_area_percent,
        "crop_padding_percent": settings.crop_padding_percent,
        "crop_background_tolerance": settings.crop_background_tolerance,
        "crop_selected_analysis": settings.crop_selected_analysis,
        "background_model": settings.background_model,
        "background_model_name": preferred_model_name(
            settings.background_model, settings.background_device
        ),
        "background_device": settings.background_device,
        "background_device_name": preferred_device_name(settings.background_device),
        "huggingface_token_configured": bool(settings.huggingface_token),
        "danbooru_login": settings.danbooru_login,
        "danbooru_api_key_configured": bool(settings.danbooru_api_key),
        "e621_login": settings.e621_login,
        "e621_api_key_configured": bool(settings.e621_api_key),
        "gelbooru_user_id": settings.gelbooru_user_id,
        "gelbooru_api_key_configured": bool(settings.gelbooru_api_key),
        "rule34_user_id": settings.rule34_user_id,
        "rule34_api_key_configured": bool(settings.rule34_api_key),
        "furaffinity_cookie_a_configured": bool(settings.furaffinity_cookie_a),
        "furaffinity_cookie_b_configured": bool(settings.furaffinity_cookie_b),
        "saucenao_api_key_configured": bool(settings.saucenao_api_key),
    }


def _error(code, message, status):
    return jsonify({"error": {"code": code, "message": message, "details": {}}}), status
