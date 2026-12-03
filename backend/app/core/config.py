import os
from typing import List, Union
from pydantic import AnyHttpUrl, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """
    Central Application Settings loaded from environment variables or .env file.
    """
    PROJECT_NAME: str = "EmergencySOS Backend API"
    VERSION: str = "1.0.0"
    API_V1_STR: str = "/api/v1"
    ENVIRONMENT: str = "development"
    DEBUG: bool = True

    # Server configuration
    HOST: str = "0.0.0.0"
    PORT: int = 8000

    # CORS configuration
    CORS_ORIGINS: List[str] = [
        "http://localhost:8081",
        "http://localhost:19000",
        "http://localhost:19006",
        "*",
    ]

    @field_validator("CORS_ORIGINS", mode="before")
    @classmethod
    def assemble_cors_origins(cls, v: Union[str, List[str]]) -> List[str]:
        if isinstance(v, str) and not v.startswith("["):
            return [i.strip() for i in v.split(",")]
        elif isinstance(v, (list, str)):
            return v
        raise ValueError(v)

    # SQLite database configuration by default
    DATABASE_URL: str = "sqlite:///./emergency_sos.db"

    # Security
    SECRET_KEY: str = "temporary-dev-secret-key-change-in-production"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 1440

    # Additional Services Integrations
    GOOGLE_MAPS_API_KEY: str = ""
    FIREBASE_CREDENTIALS_PATH: str = ""

    # Server-Side WhatsApp Dispatch Configuration
    # Supported WHATSAPP_PROVIDER values: "twilio", "meta" (or "cloud_api"), "callmebot"
    WHATSAPP_PROVIDER: str = ""
    TWILIO_ACCOUNT_SID: str = ""
    TWILIO_AUTH_TOKEN: str = ""
    TWILIO_WHATSAPP_FROM: str = ""
    WHATSAPP_CLOUD_ACCESS_TOKEN: str = ""
    WHATSAPP_CLOUD_PHONE_NUMBER_ID: str = ""
    WHATSAPP_CLOUD_API_VERSION: str = "v21.0"
    CALLMEBOT_API_KEY: str = ""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=True,
        extra="ignore",
    )


settings = Settings()
