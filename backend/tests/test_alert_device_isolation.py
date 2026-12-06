from sqlalchemy import create_engine, inspect, text


def test_device_isolation_post_get_and_legacy_exclusion(client):
    """Alerts posted with different device_ids are strictly isolated and legacy NULL rows are never returned."""
    from tests.conftest import TestingSessionLocal
    from app.models.alert import SOSAlert, AlertStatus
    from app.models.user import User
    from app.core.security import get_password_hash

    with TestingSessionLocal() as db_session:
        # Create a legacy row with device_id=None on shared user_id=1
        legacy_user = db_session.query(User).filter(User.id == 1).first()
        if not legacy_user:
            legacy_user = User(
                id=1,
                email="legacy1@emergencysos.org",
                phone_number="+15550000001",
                full_name="Legacy User",
                hashed_password=get_password_hash("legacy-pass-123"),
                is_active=True,
            )
            db_session.add(legacy_user)
            db_session.commit()

        legacy_alert = SOSAlert(
            user_id=1,
            device_id=None,
            status=AlertStatus.TRIGGERED,
            latitude=10.0,
            longitude=20.0,
            message="Legacy shared alert",
        )
        db_session.add(legacy_alert)
        db_session.commit()

    # Phone A creates an alert via POST /alerts
    res_a = client.post(
        "/alerts",
        json={
            "device_id": "11111111-1111-4111-8111-111111111111",
            "latitude": 22.5726,
            "longitude": 88.3639,
            "message": "Phone A alert",
        },
    )
    assert res_a.status_code == 201
    alert_a = res_a.json()
    assert alert_a["device_id"] == "11111111-1111-4111-8111-111111111111"

    # Phone B creates an alert via POST /api/v1/sos/trigger
    res_b = client.post(
        "/api/v1/sos/trigger",
        json={
            "device_id": "22222222-2222-4222-8222-222222222222",
            "latitude": 19.0760,
            "longitude": 72.8777,
            "message": "Phone B alert",
        },
    )
    assert res_b.status_code == 201
    alert_b = res_b.json()
    assert alert_b["device_id"] == "22222222-2222-4222-8222-222222222222"

    # Fresh Phone C with 0 alerts sees empty history (never legacy NULL rows or A/B rows)
    get_c = client.get("/alerts", params={"device_id": "33333333-3333-4333-8333-333333333333"})
    assert get_c.status_code == 200
    assert get_c.json() == []

    # Phone A only sees Phone A alert across both /alerts and /api/v1/alerts
    get_a = client.get("/api/v1/alerts", params={"device_id": "11111111-1111-4111-8111-111111111111"})
    assert get_a.status_code == 200
    items_a = get_a.json()
    assert len(items_a) == 1
    assert items_a[0]["id"] == alert_a["id"]
    assert items_a[0]["message"] == "Phone A alert"

    # Phone B only sees Phone B alert
    get_b = client.get("/alerts", params={"device_id": "22222222-2222-4222-8222-222222222222"})
    assert get_b.status_code == 200
    items_b = get_b.json()
    assert len(items_b) == 1
    assert items_b[0]["id"] == alert_b["id"]

    # GET /alerts requires device_id query param, and POST /alerts requires device_id
    assert client.get("/alerts").status_code == 422
    assert (
        client.post(
            "/alerts",
            json={"latitude": 22.5726, "longitude": 88.3639},
        ).status_code
        == 400
    )


def test_delete_all_and_single_device_alerts(client):
    """DELETE /alerts?device_id=... and DELETE /alerts/{id}?device_id=... permanently remove only that device's alerts."""
    dev_a = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
    dev_b = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"

    a1 = client.post(
        "/alerts",
        json={"device_id": dev_a, "latitude": 12.9716, "longitude": 77.5946, "message": "A1"},
    ).json()
    a2 = client.post(
        "/alerts",
        json={"device_id": dev_a, "latitude": 12.9720, "longitude": 77.5950, "status": "CANCELLED"},
    ).json()
    b1 = client.post(
        "/alerts",
        json={"device_id": dev_b, "latitude": 28.6139, "longitude": 77.2090, "message": "B1"},
    ).json()

    # Add breadcrumb on a1 to ensure cascaded child delete succeeds cleanly
    bc_res = client.post(
        "/api/v1/location/breadcrumb",
        json={"alert_id": a1["id"], "latitude": 12.9718, "longitude": 77.5948},
    )
    assert bc_res.status_code == 201

    # Cross-device single delete is rejected with 404
    wrong_del = client.delete(f"/alerts/{b1['id']}", params={"device_id": dev_a})
    assert wrong_del.status_code == 404

    # Delete all alerts for dev_a
    del_all = client.delete("/alerts", params={"device_id": dev_a})
    assert del_all.status_code == 200
    assert del_all.json() == {"status": "deleted", "deleted_count": 2}

    # Verify dev_a is empty while dev_b is untouched
    assert client.get("/alerts", params={"device_id": dev_a}).json() == []
    rem_b = client.get("/alerts", params={"device_id": dev_b}).json()
    assert len(rem_b) == 1
    assert rem_b[0]["id"] == b1["id"]

    # Delete single alert for dev_b
    del_one = client.delete(f"/alerts/{b1['id']}", params={"device_id": dev_b})
    assert del_one.status_code == 200
    assert del_one.json() == {"status": "deleted", "deleted_count": 1}
    assert client.get("/alerts", params={"device_id": dev_b}).json() == []


def test_startup_migration_adds_device_id_column(tmp_path):
    """run_startup_migrations safely adds nullable device_id column to sos_alerts, emergency_contacts, and users tables."""
    from app.core.database import run_startup_migrations

    db_file = tmp_path / "legacy_migration.db"
    test_engine = create_engine(f"sqlite:///{db_file}")

    with test_engine.begin() as conn:
        conn.execute(
            text(
                "CREATE TABLE sos_alerts (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, latitude FLOAT NOT NULL, longitude FLOAT NOT NULL);"
            )
        )
        conn.execute(
            text(
                "CREATE TABLE emergency_contacts (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, name VARCHAR(120) NOT NULL, phone_number VARCHAR(25) NOT NULL);"
            )
        )
        conn.execute(
            text(
                "CREATE TABLE users (id INTEGER PRIMARY KEY, full_name VARCHAR(120) NOT NULL, phone_number VARCHAR(25) NOT NULL, email VARCHAR(120) NOT NULL, hashed_password VARCHAR(255) NOT NULL);"
            )
        )

    for tbl in ("sos_alerts", "emergency_contacts", "users"):
        assert "device_id" not in {c["name"] for c in inspect(test_engine).get_columns(tbl)}

    run_startup_migrations(test_engine)
    run_startup_migrations(test_engine)  # Idempotent second call

    for tbl in ("sos_alerts", "emergency_contacts", "users"):
        assert "device_id" in {c["name"] for c in inspect(test_engine).get_columns(tbl)}
    test_engine.dispose()


def test_profile_isolation_by_device_id(client):
    """GET/POST/PUT /profile strictly isolate user profiles by device_id and ignore legacy NULL rows."""
    from tests.conftest import TestingSessionLocal
    from app.models.user import User
    from app.core.security import get_password_hash

    with TestingSessionLocal() as db:
        db.add(
            User(
                device_id=None,
                full_name="Legacy Shared User",
                phone_number="+15551112222",
                email="legacy_shared@emergencysos.org",
                hashed_password=get_password_hash("legacy123"),
                is_active=True,
            )
        )
        db.commit()

    dev_a = "aaaa1111-1111-4111-8111-aaaaaaaa1111"
    dev_b = "bbbb2222-2222-4222-8222-bbbbbbbb2222"

    # Brand new device does not see legacy NULL row
    assert client.get("/profile", params={"device_id": dev_a}).status_code == 404
    assert client.get("/profile").status_code == 422
    assert client.post("/profile", json={"full_name": "Missing Device"}).status_code == 400

    # Save profile for Phone A
    res_a = client.post(
        "/profile",
        json={
            "device_id": dev_a,
            "full_name": "Device A User",
            "phone_number": "+919800000001",
            "blood_group": "A+",
            "medical_notes": "Penicillin allergy",
        },
    )
    assert res_a.status_code == 200
    assert res_a.json()["full_name"] == "Device A User"
    assert res_a.json()["device_id"] == dev_a

    # Save profile for Phone B via PUT /api/v1/profile
    res_b = client.put(
        "/api/v1/profile",
        json={
            "device_id": dev_b,
            "full_name": "Device B User",
            "phone_number": "+919800000002",
            "blood_group": "O-",
        },
    )
    assert res_b.status_code == 200
    assert res_b.json()["full_name"] == "Device B User"

    # Cross-check isolation
    fetch_a = client.get("/profile", params={"device_id": dev_a})
    fetch_b = client.get("/api/v1/profile", params={"device_id": dev_b})
    assert fetch_a.status_code == 200
    assert fetch_b.status_code == 200
    assert fetch_a.json()["full_name"] == "Device A User"
    assert fetch_a.json()["blood_group"] == "A+"
    assert fetch_b.json()["full_name"] == "Device B User"
    assert fetch_b.json()["blood_group"] == "O-"


def test_contacts_isolation_and_permanent_delete_by_device_id(client):
    """Contacts are isolated per device_id, ignore legacy NULL rows, and deleted contacts stay deleted."""
    from tests.conftest import TestingSessionLocal
    from app.models.emergency_contact import EmergencyContact
    from app.models.user import User
    from app.core.security import get_password_hash

    with TestingSessionLocal() as db:
        legacy_user = User(
            device_id=None,
            full_name="Legacy Contact Owner",
            phone_number="+15553334444",
            email="legacy_owner@emergencysos.org",
            hashed_password=get_password_hash("legacy123"),
            is_active=True,
        )
        db.add(legacy_user)
        db.commit()
        db.refresh(legacy_user)
        db.add(
            EmergencyContact(
                user_id=legacy_user.id,
                device_id=None,
                name="Legacy Ghost Contact",
                phone_number="+15559998888",
                relationship_label="Legacy",
                is_primary=True,
            )
        )
        db.commit()

    dev_a = "cccc3333-3333-4333-8333-cccccccc3333"
    dev_b = "dddd4444-4444-4444-8444-dddddddd4444"

    # Fresh phone starts empty & GET /contacts requires device_id
    assert client.get("/contacts").status_code == 422
    assert client.get("/contacts", params={"device_id": dev_a}).json() == []

    # Create contacts for A and B
    c_a = client.post(
        "/contacts",
        json={
            "device_id": dev_a,
            "name": "Alice Mom",
            "phone_number": "+919111111111",
            "relationship_label": "Mother",
            "is_primary": True,
        },
    ).json()
    c_b = client.post(
        "/api/v1/contacts/",
        json={
            "device_id": dev_b,
            "name": "Bob Brother",
            "phone_number": "+919222222222",
            "relationship_label": "Brother",
            "is_primary": True,
        },
    ).json()

    # Verify strict per-device reads
    list_a = client.get("/contacts", params={"device_id": dev_a}).json()
    list_b = client.get("/api/v1/contacts/", params={"device_id": dev_b}).json()
    assert len(list_a) == 1 and list_a[0]["name"] == "Alice Mom"
    assert len(list_b) == 1 and list_b[0]["name"] == "Bob Brother"

    # Cross-device update & delete return 404
    assert (
        client.put(
            f"/contacts/{c_b['id']}",
            params={"device_id": dev_a},
            json={"device_id": dev_a, "name": "Hijack"},
        ).status_code
        == 404
    )
    assert client.delete(f"/contacts/{c_b['id']}", params={"device_id": dev_a}).status_code == 404

    # Delete dev_a contact permanently and verify it stays deleted
    del_res = client.delete(f"/contacts/{c_a['id']}", params={"device_id": dev_a})
    assert del_res.status_code == 200
    assert del_res.json()["status"] == "deleted"
    assert client.get("/contacts", params={"device_id": dev_a}).json() == []
    # Confirm dev_b contact was untouched
    assert len(client.get("/contacts", params={"device_id": dev_b}).json()) == 1
