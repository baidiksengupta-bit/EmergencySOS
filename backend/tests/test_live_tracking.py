import httpx
import pytest


def test_live_tracking_lifecycle_root_and_v1(client, auth_user):
    """
    Verifies start -> update -> status -> /track/{session_id} -> stop across both
    /sos/live/* and /api/v1/sos/live/* routes.
    """
    # 1. Start live session via POST /sos/live/start (authenticated)
    start_res = client.post(
        "/sos/live/start",
        json={"lat": 37.7749, "lon": -122.4194, "accuracy": 12.5},
        headers=auth_user["headers"],
    )
    assert start_res.status_code == 201
    start_data = start_res.json()
    session_id = start_data["session_id"]
    assert session_id
    assert start_data["tracking_url"].endswith(f"/track/{session_id}")
    assert start_data["user_id"] == auth_user["user_id"]
    assert start_data["user_name"] == auth_user["payload"]["full_name"]
    assert start_data["is_active"] is True
    assert start_data["lat"] == pytest.approx(37.7749)
    assert start_data["lon"] == pytest.approx(-122.4194)
    assert start_data["accuracy"] == pytest.approx(12.5)
    assert start_data["whatsapp_delivery"]["delivery_status"] in ("NO_RECIPIENTS", "UNCONFIGURED")

    # 2. Update location via POST /sos/live/{session_id}/update
    update_res = client.post(
        f"/sos/live/{session_id}/update",
        json={"lat": 37.7755, "lon": -122.4180, "accuracy": 6.0},
    )
    assert update_res.status_code == 200
    updated_data = update_res.json()
    assert updated_data["lat"] == pytest.approx(37.7755)
    assert updated_data["lon"] == pytest.approx(-122.4180)
    assert updated_data["accuracy"] == pytest.approx(6.0)
    assert updated_data["is_active"] is True

    # 3. Poll status via both /sos/live/{id}/status and /api/v1/sos/live/{id}/status
    status_res = client.get(f"/sos/live/{session_id}/status")
    assert status_res.status_code == 200
    assert status_res.json()["lat"] == pytest.approx(37.7755)

    v1_status_res = client.get(f"/api/v1/sos/live/{session_id}/status")
    assert v1_status_res.status_code == 200
    assert v1_status_res.json()["lon"] == pytest.approx(-122.4180)

    # 4. Serve mobile-friendly Leaflet + OSM HTML tracking page at GET /track/{session_id}
    track_res = client.get(f"/track/{session_id}")
    assert track_res.status_code == 200
    assert "text/html" in track_res.headers["content-type"]
    html_body = track_res.text
    assert "leaflet" in html_body.lower()
    assert "openstreetmap.org" in html_body
    assert "/sos/live/" in html_body
    assert "Get Directions" in html_body
    assert "https://www.google.com/maps/dir/?api=1&destination=37.7755,-122.418" in html_body
    assert "Test Guardian" in html_body

    # 5. Stop live tracking via POST /sos/live/{session_id}/stop
    stop_res = client.post(f"/sos/live/{session_id}/stop")
    assert stop_res.status_code == 200
    assert stop_res.json()["is_active"] is False

    # 6. Further updates on ended session return 400
    after_stop_update = client.post(
        f"/sos/live/{session_id}/update",
        json={"lat": 37.7760, "lon": -122.4170},
    )
    assert after_stop_update.status_code == 400


def test_live_tracking_unauthenticated_and_v1_prefix(client):
    """Unauthenticated /api/v1/sos/live/start works cleanly with explicit user_name."""
    res = client.post(
        "/api/v1/sos/live/start",
        json={"lat": 28.6139, "lon": 77.2090, "user_name": "Riya Sharma"},
    )
    assert res.status_code == 201
    data = res.json()
    assert data["user_name"] == "Riya Sharma"
    assert data["is_active"] is True

    track_res = client.get(f"/track/{data['session_id']}")
    assert track_res.status_code == 200
    assert "Riya Sharma" in track_res.text


def test_live_tracking_not_found(client):
    """Unknown session_id returns 404 across status, update, stop, and /track."""
    assert client.get("/sos/live/missing-session/status").status_code == 404
    assert client.post("/sos/live/missing-session/stop").status_code == 404
    assert client.post(
        "/sos/live/missing-session/update",
        json={"lat": 0.0, "lon": 0.0},
    ).status_code == 404
    assert client.get("/track/missing-session").status_code == 404


def test_whatsapp_dispatch_twilio_on_live_start(client, auth_user, monkeypatch):
    """Twilio provider sends WhatsApp alert with name, coords, and tracking_url to all saved contacts."""
    # Add two saved contacts
    client.post(
        "/api/v1/contacts/",
        json={"name": "Mom", "phone_number": "+1 (555) 111-2222", "is_primary": True},
        headers=auth_user["headers"],
    )
    client.post(
        "/api/v1/contacts/",
        json={"name": "Dad", "phone_number": "+1 (555) 333-4444", "is_primary": False},
        headers=auth_user["headers"],
    )

    monkeypatch.setenv("WHATSAPP_PROVIDER", "twilio")
    monkeypatch.setenv("TWILIO_ACCOUNT_SID", "AC_TEST_123")
    monkeypatch.setenv("TWILIO_AUTH_TOKEN", "auth_token_secret")
    monkeypatch.setenv("TWILIO_WHATSAPP_FROM", "+14155238886")

    recorded_calls = []

    class MockAsyncClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def post(self, url, auth=None, data=None, headers=None, json=None):
            recorded_calls.append({"url": url, "auth": auth, "data": data})
            return httpx.Response(201, json={"sid": "SM_MOCK"})

    monkeypatch.setattr(httpx, "AsyncClient", MockAsyncClient)

    res = client.post(
        "/sos/live/start",
        json={"lat": 37.7749, "lon": -122.4194},
        headers=auth_user["headers"],
    )
    assert res.status_code == 201
    payload = res.json()
    assert payload["whatsapp_delivery"]["provider"] == "twilio"
    assert payload["whatsapp_delivery"]["delivery_status"] == "ACCEPTED"
    assert payload["whatsapp_delivery"]["confirmed_count"] == 2
    assert len(recorded_calls) == 2

    tos = [c["data"]["To"] for c in recorded_calls]
    assert "whatsapp:+15551112222" in tos
    assert "whatsapp:+15553334444" in tos
    body = recorded_calls[0]["data"]["Body"]
    assert "Test Guardian" in body
    assert "37.774900, -122.419400" in body
    assert payload["tracking_url"] in body


def test_whatsapp_dispatch_meta_and_callmebot_on_sos_trigger(client, auth_user, monkeypatch):
    """Meta Cloud API & CallMeBot providers work via POST /api/v1/sos/trigger."""
    client.post(
        "/api/v1/contacts/",
        json={"name": "Contact One", "phone_number": "+919876543210", "is_primary": True},
        headers=auth_user["headers"],
    )

    # 1. Meta Cloud API
    monkeypatch.setenv("WHATSAPP_PROVIDER", "meta")
    monkeypatch.setenv("WHATSAPP_CLOUD_ACCESS_TOKEN", "meta-token")
    monkeypatch.setenv("WHATSAPP_CLOUD_PHONE_NUMBER_ID", "123456789")

    meta_calls = []

    class MockMetaClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def post(self, url, headers=None, json=None, auth=None, data=None):
            meta_calls.append({"url": url, "headers": headers, "json": json})
            return httpx.Response(200, json={"messages": [{"id": "wamid.1"}]})

    monkeypatch.setattr(httpx, "AsyncClient", MockMetaClient)

    res_meta = client.post(
        "/api/v1/sos/trigger",
        json={"latitude": 28.6139, "longitude": 77.2090},
        headers=auth_user["headers"],
    )
    assert res_meta.status_code == 201
    meta_data = res_meta.json()
    assert "/track/" in meta_data["tracking_url"]
    assert meta_data["whatsapp_delivery"]["provider"] == "meta"
    assert meta_data["whatsapp_delivery"]["delivery_status"] == "ACCEPTED"
    assert meta_calls[0]["json"]["to"] == "919876543210"
    assert meta_data["tracking_url"] in meta_calls[0]["json"]["text"]["body"]

    # 2. CallMeBot
    monkeypatch.setenv("WHATSAPP_PROVIDER", "callmebot")
    monkeypatch.setenv("CALLMEBOT_API_KEY", "cmb-key-999")
    cmb_calls = []

    class MockCallMeBotClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def get(self, url, params=None):
            cmb_calls.append({"url": url, "params": params})
            return httpx.Response(200, text="Message queued")

    monkeypatch.setattr(httpx, "AsyncClient", MockCallMeBotClient)

    res_cmb = client.post(
        "/api/v1/sos/trigger",
        json={"latitude": 28.6139, "longitude": 77.2090},
        headers=auth_user["headers"],
    )
    assert res_cmb.status_code == 201
    cmb_data = res_cmb.json()
    assert cmb_data["whatsapp_delivery"]["provider"] == "callmebot"
    assert cmb_data["whatsapp_delivery"]["delivery_status"] == "ACCEPTED"
    assert cmb_calls[0]["params"]["apikey"] == "cmb-key-999"
    assert cmb_data["tracking_url"] in cmb_calls[0]["params"]["text"]


def test_whatsapp_failure_never_breaks_live_start_or_sos(client, auth_user, monkeypatch):
    """Provider exceptions or missing credentials gracefully degrade without failing SOS."""
    client.post(
        "/api/v1/contacts/",
        json={"name": "Emergency Helper", "phone_number": "+15559990000", "is_primary": True},
        headers=auth_user["headers"],
    )

    # Case A: Missing credentials -> UNCONFIGURED, 201 OK
    monkeypatch.setenv("WHATSAPP_PROVIDER", "twilio")
    monkeypatch.delenv("TWILIO_ACCOUNT_SID", raising=False)
    monkeypatch.delenv("TWILIO_AUTH_TOKEN", raising=False)
    monkeypatch.delenv("TWILIO_WHATSAPP_FROM", raising=False)

    res_unconfigured = client.post(
        "/sos/live/start",
        json={"lat": 37.7749, "lon": -122.4194},
        headers=auth_user["headers"],
    )
    assert res_unconfigured.status_code == 201
    assert res_unconfigured.json()["whatsapp_delivery"]["delivery_status"] == "UNCONFIGURED"

    # Case B: Provider network timeout -> FAILED, 201 OK
    monkeypatch.setenv("TWILIO_ACCOUNT_SID", "AC_TEST")
    monkeypatch.setenv("TWILIO_AUTH_TOKEN", "SECRET")
    monkeypatch.setenv("TWILIO_WHATSAPP_FROM", "+14155238886")

    class FailingClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def post(self, *args, **kwargs):
            raise httpx.ConnectTimeout("Simulated network failure")

    monkeypatch.setattr(httpx, "AsyncClient", FailingClient)

    res_failed = client.post(
        "/api/v1/sos/trigger",
        json={"latitude": 37.7749, "longitude": -122.4194},
        headers=auth_user["headers"],
    )
    assert res_failed.status_code == 201
    assert res_failed.json()["whatsapp_delivery"]["delivery_status"] == "FAILED"


def test_sos_trigger_with_existing_live_session_skips_duplicate_whatsapp(client, auth_user, monkeypatch):
    """Passing live_session_id from /sos/live/start prevents duplicate WhatsApp dispatches."""
    client.post(
        "/api/v1/contacts/",
        json={"name": "Primary", "phone_number": "+15550001234", "is_primary": True},
        headers=auth_user["headers"],
    )

    monkeypatch.setenv("WHATSAPP_PROVIDER", "callmebot")
    monkeypatch.setenv("CALLMEBOT_API_KEY", "cmb-dedup")
    call_count = 0

    class CountingClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def get(self, url, params=None):
            nonlocal call_count
            call_count += 1
            return httpx.Response(200, text="OK")

    monkeypatch.setattr(httpx, "AsyncClient", CountingClient)

    start_res = client.post(
        "/api/v1/sos/live/start",
        json={"lat": 37.7749, "lon": -122.4194},
        headers=auth_user["headers"],
    )
    assert start_res.status_code == 201
    live_session_id = start_res.json()["session_id"]
    tracking_url = start_res.json()["tracking_url"]
    assert call_count == 1

    sos_res = client.post(
        "/api/v1/sos/trigger",
        json={
            "latitude": 37.7749,
            "longitude": -122.4194,
            "live_session_id": live_session_id,
        },
        headers=auth_user["headers"],
    )
    assert sos_res.status_code == 201
    assert sos_res.json()["tracking_url"] == tracking_url
    assert call_count == 1


def test_pre_cancelled_countdown_saved_and_listed_in_history(client, auth_user):
    """Logging a cancelled SOS countdown via POST /api/v1/sos/trigger persists in history without live dispatch."""
    res = client.post(
        "/api/v1/sos/trigger",
        json={
            "user_id": auth_user["user_id"],
            "latitude": 28.6139,
            "longitude": 77.2090,
            "status": "CANCELLED",
            "cancellation_reason": "SOS countdown cancelled before dispatch",
            "contacts_notified": 0,
        },
        headers=auth_user["headers"],
    )
    assert res.status_code == 201
    created = res.json()
    assert created["status"] == "CANCELLED"
    assert created["cancellation_reason"] == "SOS countdown cancelled before dispatch"
    assert created["resolved_at"] is not None

    history_res = client.get(
        f"/api/v1/sos/history?status_filter=CANCELLED",
        headers=auth_user["headers"],
    )
    assert history_res.status_code == 200
    items = history_res.json()
    assert any(item["id"] == created["id"] and item["status"] == "CANCELLED" for item in items)


def test_update_user_profile_patch_and_user_id_fallback(client, auth_user):
    """PATCH /api/v1/auth/me updates profile fields with bearer auth or ?user_id fallback."""
    patch_res = client.patch(
        "/api/v1/auth/me",
        json={
            "full_name": "Baidik Sengupta",
            "phone_number": "+919876543210",
            "blood_group": "B+",
            "allergies": "None",
            "medical_notes": "Blood Group: B+",
        },
        headers=auth_user["headers"],
    )
    assert patch_res.status_code == 200
    updated = patch_res.json()
    assert updated["full_name"] == "Baidik Sengupta"
    assert updated["phone_number"] == "+919876543210"
    assert updated["blood_group"] == "B+"

    fallback_res = client.patch(
        f"/api/v1/auth/me?user_id={auth_user['user_id']}",
        json={"blood_group": "O+"},
    )
    assert fallback_res.status_code == 200
    assert fallback_res.json()["blood_group"] == "O+"



