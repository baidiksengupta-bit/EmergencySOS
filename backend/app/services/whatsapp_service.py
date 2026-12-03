"""
Automatic Server-Side WhatsApp Alert Dispatch Service.
Supports Twilio WhatsApp API, Meta WhatsApp Cloud API, and CallMeBot via WHATSAPP_PROVIDER.
Fails gracefully when credentials are unconfigured or providers error so SMS and live tracking never break.
"""

import logging
import os
import re
from typing import Any, Dict, Iterable, List, Optional
import httpx

from app.core.config import settings

logger = logging.getLogger("emergency_sos.whatsapp")


def _get_env_or_setting(key: str, default: str = "") -> str:
    env_val = os.getenv(key)
    if env_val is not None:
        return env_val.strip()
    setting_val = getattr(settings, key, default)
    return str(setting_val or default).strip()


def _normalize_phone_number(phone: Optional[str]) -> str:
    """Strip formatting characters while preserving an optional leading '+'."""
    if not phone:
        return ""
    trimmed = phone.strip()
    has_plus = trimmed.startswith("+")
    digits = re.sub(r"\D", "", trimmed)
    if not digits:
        return ""
    return f"+{digits}" if has_plus else digits


def _format_twilio_address(phone: str) -> str:
    cleaned = phone.strip()
    if cleaned.lower().startswith("whatsapp:"):
        return cleaned
    normalized = _normalize_phone_number(cleaned)
    if not normalized:
        return ""
    if not normalized.startswith("+"):
        normalized = f"+{normalized}"
    return f"whatsapp:{normalized}"


def build_whatsapp_alert_message(
    user_name: str,
    latitude: float,
    longitude: float,
    tracking_url: Optional[str] = None,
) -> str:
    """Format the emergency WhatsApp alert containing user name, coordinates, and live map URL."""
    display_name = (user_name or "Emergency User").strip() or "Emergency User"
    maps_url = f"https://www.google.com/maps/search/?api=1&query={latitude},{longitude}"
    lines = [
        "EMERGENCY SOS ALERT!",
        f"{display_name} needs urgent help.",
        f"GPS Coordinates: {latitude:.6f}, {longitude:.6f}",
    ]
    if tracking_url:
        lines.append(f"Live Tracking Map: {tracking_url}")
    lines.append(f"Google Maps: {maps_url}")
    return "\n".join(lines)


class WhatsAppDispatchService:
    """Dispatches emergency WhatsApp alerts to saved emergency contacts."""

    async def send_emergency_whatsapp_alerts(
        self,
        contacts: Iterable[Any],
        user_name: str,
        latitude: float,
        longitude: float,
        tracking_url: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        Send a WhatsApp alert to every saved contact with a phone number.
        Never raises: returns a structured delivery status dict on all paths.
        """
        provider_raw = _get_env_or_setting("WHATSAPP_PROVIDER").lower()
        provider_alias_map = {
            "twilio": "twilio",
            "meta": "meta",
            "cloud_api": "meta",
            "whatsapp_cloud": "meta",
            "callmebot": "callmebot",
        }
        provider = provider_alias_map.get(provider_raw, provider_raw)

        # Deduplicate valid normalized contact numbers while preserving order
        seen_phones = set()
        recipient_phones: List[str] = []
        for contact in contacts or []:
            raw_phone = getattr(contact, "phone_number", None)
            if raw_phone is None and isinstance(contact, dict):
                raw_phone = contact.get("phone_number")
            normalized = _normalize_phone_number(raw_phone)
            if normalized and normalized not in seen_phones:
                seen_phones.add(normalized)
                recipient_phones.append(normalized)

        if not recipient_phones:
            return {
                "provider": provider or "unconfigured",
                "delivery_status": "NO_RECIPIENTS",
                "confirmed_count": 0,
                "failed_count": 0,
                "recipient_count": 0,
                "details": "No emergency contact phone numbers found for WhatsApp dispatch.",
            }

        if not provider or provider in ("disabled", "none"):
            logger.info("WHATSAPP_PROVIDER not configured; skipping server-side WhatsApp dispatch.")
            return {
                "provider": "unconfigured",
                "delivery_status": "UNCONFIGURED",
                "confirmed_count": 0,
                "failed_count": 0,
                "recipient_count": len(recipient_phones),
                "details": "WHATSAPP_PROVIDER is not configured; SMS and live tracking remain unaffected.",
            }

        if provider not in ("twilio", "meta", "callmebot"):
            logger.warning("Unsupported WHATSAPP_PROVIDER '%s'; skipping dispatch.", provider)
            return {
                "provider": provider,
                "delivery_status": "UNCONFIGURED",
                "confirmed_count": 0,
                "failed_count": 0,
                "recipient_count": len(recipient_phones),
                "details": f"Unsupported WHATSAPP_PROVIDER '{provider}'. Expected twilio, meta, or callmebot.",
            }

        message_body = build_whatsapp_alert_message(
            user_name=user_name,
            latitude=latitude,
            longitude=longitude,
            tracking_url=tracking_url,
        )

        # Validate credentials upfront so missing config fails gracefully without network calls
        if provider == "twilio":
            account_sid = _get_env_or_setting("TWILIO_ACCOUNT_SID")
            auth_token = _get_env_or_setting("TWILIO_AUTH_TOKEN")
            whatsapp_from = _format_twilio_address(_get_env_or_setting("TWILIO_WHATSAPP_FROM"))
            if not (account_sid and auth_token and whatsapp_from):
                logger.warning("Twilio WhatsApp credentials missing; skipping dispatch.")
                return {
                    "provider": "twilio",
                    "delivery_status": "UNCONFIGURED",
                    "confirmed_count": 0,
                    "failed_count": 0,
                    "recipient_count": len(recipient_phones),
                    "details": "Twilio WhatsApp credentials (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_WHATSAPP_FROM) are incomplete.",
                }
        elif provider == "meta":
            access_token = _get_env_or_setting("WHATSAPP_CLOUD_ACCESS_TOKEN") or _get_env_or_setting("META_WHATSAPP_TOKEN")
            phone_number_id = _get_env_or_setting("WHATSAPP_CLOUD_PHONE_NUMBER_ID") or _get_env_or_setting("META_PHONE_NUMBER_ID")
            api_version = _get_env_or_setting("WHATSAPP_CLOUD_API_VERSION", "v21.0") or "v21.0"
            if not (access_token and phone_number_id):
                logger.warning("Meta WhatsApp Cloud API credentials missing; skipping dispatch.")
                return {
                    "provider": "meta",
                    "delivery_status": "UNCONFIGURED",
                    "confirmed_count": 0,
                    "failed_count": 0,
                    "recipient_count": len(recipient_phones),
                    "details": "Meta Cloud API credentials (WHATSAPP_CLOUD_ACCESS_TOKEN, WHATSAPP_CLOUD_PHONE_NUMBER_ID) are incomplete.",
                }
        else:  # callmebot
            api_key = _get_env_or_setting("CALLMEBOT_API_KEY")
            if not api_key:
                logger.warning("CallMeBot API key missing; skipping dispatch.")
                return {
                    "provider": "callmebot",
                    "delivery_status": "UNCONFIGURED",
                    "confirmed_count": 0,
                    "failed_count": 0,
                    "recipient_count": len(recipient_phones),
                    "details": "CALLMEBOT_API_KEY is not configured.",
                }

        confirmed = 0
        failed = 0
        errors: List[str] = []

        try:
            async with httpx.AsyncClient(timeout=8.0) as client:
                for phone in recipient_phones:
                    try:
                        if provider == "twilio":
                            to_addr = _format_twilio_address(phone)
                            res = await client.post(
                                f"https://api.twilio.com/2010-04-01/Accounts/{account_sid}/Messages.json",
                                auth=(account_sid, auth_token),
                                data={
                                    "From": whatsapp_from,
                                    "To": to_addr,
                                    "Body": message_body,
                                },
                            )
                        elif provider == "meta":
                            res = await client.post(
                                f"https://graph.facebook.com/{api_version}/{phone_number_id}/messages",
                                headers={"Authorization": f"Bearer {access_token}"},
                                json={
                                    "messaging_product": "whatsapp",
                                    "to": phone.lstrip("+"),
                                    "type": "text",
                                    "text": {"preview_url": True, "body": message_body},
                                },
                            )
                        else:  # callmebot
                            res = await client.get(
                                "https://api.callmebot.com/whatsapp.php",
                                params={
                                    "phone": phone,
                                    "text": message_body,
                                    "apikey": api_key,
                                },
                            )

                        if 200 <= res.status_code < 300:
                            confirmed += 1
                        else:
                            failed += 1
                            errors.append(f"{phone}: HTTP {res.status_code}")
                    except Exception as send_err:
                        failed += 1
                        errors.append(f"{phone}: {send_err}")
                        logger.warning("WhatsApp dispatch error for %s via %s: %s", phone, provider, send_err)
        except Exception as client_err:
            logger.error("WhatsApp HTTP client initialization error: %s", client_err)
            return {
                "provider": provider,
                "delivery_status": "FAILED",
                "confirmed_count": confirmed,
                "failed_count": len(recipient_phones) - confirmed,
                "recipient_count": len(recipient_phones),
                "details": f"WhatsApp client error: {client_err}",
            }

        if confirmed == len(recipient_phones):
            status_str = "ACCEPTED"
        elif confirmed > 0:
            status_str = "PARTIAL"
        else:
            status_str = "FAILED"

        detail_str = (
            f"Dispatched via {provider}: {confirmed}/{len(recipient_phones)} succeeded."
            if not errors
            else f"Dispatched via {provider}: {confirmed}/{len(recipient_phones)} succeeded. Errors: {'; '.join(errors[:3])}"
        )

        return {
            "provider": provider,
            "delivery_status": status_str,
            "confirmed_count": confirmed,
            "failed_count": failed,
            "recipient_count": len(recipient_phones),
            "details": detail_str,
        }


whatsapp_service = WhatsAppDispatchService()
