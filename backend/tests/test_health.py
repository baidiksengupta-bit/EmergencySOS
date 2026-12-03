def test_root_endpoint(client):
    response = client.get("/")
    assert response.status_code == 200
    data = response.json()
    assert "service" in data
    assert "version" in data


def test_health_check_endpoint(client):
    response = client.get("/api/v1/health")
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "online"
    assert data["database"] == "connected"


def test_root_health_alias_endpoint(client):
    response = client.get("/health")
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "online"


def test_api_v1_root_endpoint(client):
    res_slash = client.get("/api/v1/")
    assert res_slash.status_code == 200
    assert res_slash.json()["status"] == "online"

    res_no_slash = client.get("/api/v1")
    assert res_no_slash.status_code == 200
    assert res_no_slash.json()["status"] == "online"


def test_database_url_normalization_and_engine_kwargs(monkeypatch):
    import importlib.util
    from app.core.database import normalize_database_url, build_engine_kwargs

    # Simulate psycopg3 installed
    monkeypatch.setattr(
        importlib.util,
        "find_spec",
        lambda name: object() if name == "psycopg" else None,
    )
    assert (
        normalize_database_url("postgres://user:pass@ep-demo-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require")
        == "postgresql+psycopg://user:pass@ep-demo-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require"
    )
    assert (
        normalize_database_url("postgresql://user:pass@ep-demo.us-east-2.aws.neon.tech/neondb")
        == "postgresql+psycopg://user:pass@ep-demo.us-east-2.aws.neon.tech/neondb"
    )

    # Simulate only psycopg2 installed
    monkeypatch.setattr(
        importlib.util,
        "find_spec",
        lambda name: object() if name == "psycopg2" else None,
    )
    assert (
        normalize_database_url("postgres://user:pass@host/db")
        == "postgresql+psycopg2://user:pass@host/db"
    )
    assert (
        normalize_database_url("postgresql+psycopg://user:pass@host/db")
        == "postgresql+psycopg2://user:pass@host/db"
    )

    # Verify engine kwargs for Postgres vs SQLite
    pg_kwargs = build_engine_kwargs("postgresql+psycopg://user:pass@host-pooler/db")
    assert pg_kwargs["pool_pre_ping"] is True
    assert "connect_args" not in pg_kwargs

    sqlite_kwargs = build_engine_kwargs("sqlite:///./emergency_sos.db")
    assert sqlite_kwargs["pool_pre_ping"] is True
    assert sqlite_kwargs["connect_args"] == {"check_same_thread": False}
