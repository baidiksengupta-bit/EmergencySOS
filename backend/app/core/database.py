"""
SQLAlchemy Database Configuration and Session Management.
Supports Neon PostgreSQL (psycopg3 / psycopg2) and SQLite out of the box for FastAPI.
"""

import importlib.util
import os
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.orm import declarative_base, sessionmaker
from app.core.config import settings


def _resolve_postgres_scheme() -> str:
    """Select postgresql+psycopg when psycopg3 is installed, else postgresql+psycopg2."""
    if importlib.util.find_spec("psycopg") is not None:
        return "postgresql+psycopg"
    if importlib.util.find_spec("psycopg2") is not None:
        return "postgresql+psycopg2"
    return "postgresql+psycopg"


def normalize_database_url(raw_url: str) -> str:
    """
    Normalize Postgres connection strings to use the installed SQLAlchemy driver
    (postgresql+psycopg or postgresql+psycopg2), while leaving SQLite URLs untouched.
    """
    url = raw_url.strip()
    scheme = _resolve_postgres_scheme()

    if url.startswith("postgres://"):
        return f"{scheme}://{url[len('postgres://'):]}"
    if url.startswith("postgresql://"):
        return f"{scheme}://{url[len('postgresql://'):]}"
    if url.startswith("postgresql+psycopg2://") and importlib.util.find_spec("psycopg2") is None and importlib.util.find_spec("psycopg") is not None:
        return f"postgresql+psycopg://{url[len('postgresql+psycopg2://'):]}"
    if url.startswith("postgresql+psycopg://") and importlib.util.find_spec("psycopg") is None and importlib.util.find_spec("psycopg2") is not None:
        return f"postgresql+psycopg2://{url[len('postgresql+psycopg://'):]}"
    return url


def build_engine_kwargs(database_url: str) -> dict:
    """Build SQLAlchemy create_engine kwargs tailored to SQLite vs PostgreSQL."""
    kwargs: dict = {
        "echo": settings.DEBUG,
        "pool_pre_ping": True,
    }
    if database_url.startswith("sqlite"):
        kwargs["connect_args"] = {"check_same_thread": False}
    return kwargs


DATABASE_URL = normalize_database_url(os.getenv("DATABASE_URL") or settings.DATABASE_URL)

engine = create_engine(
    DATABASE_URL,
    **build_engine_kwargs(DATABASE_URL),
)

SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

Base = declarative_base()


def run_startup_migrations(target_engine=engine) -> None:
    """
    Apply lightweight, idempotent schema migrations so existing SQLite and
    Neon PostgreSQL databases safely gain device_id columns and indexes on startup.
    """
    migrations = [
        ("sos_alerts", "ix_sos_alerts_device_id", False),
        ("emergency_contacts", "ix_emergency_contacts_device_id", False),
        ("users", "ix_users_device_id", True),
    ]

    with target_engine.begin() as conn:
        inspector = inspect(conn)
        for table_name, index_name, is_unique in migrations:
            if not inspector.has_table(table_name):
                continue

            existing_columns = {col["name"] for col in inspector.get_columns(table_name)}
            if target_engine.dialect.name == "postgresql":
                conn.execute(text(f"ALTER TABLE {table_name} ADD COLUMN IF NOT EXISTS device_id VARCHAR(128);"))
            else:
                if "device_id" not in existing_columns:
                    conn.execute(text(f"ALTER TABLE {table_name} ADD COLUMN device_id VARCHAR(128);"))

            unique_kw = "UNIQUE " if is_unique else ""
            conn.execute(
                text(f"CREATE {unique_kw}INDEX IF NOT EXISTS {index_name} ON {table_name} (device_id);")
            )


def get_db():
    """
    FastAPI dependency that yields a SQLAlchemy database session
    and ensures proper closing after the request completes.
    """
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
