"""Arranque en un paso: prepara todo y lanza el servidor con HTTPS para usarlo desde el móvil.

    python run.py            # https://<IP>:8443 (móvil) y http://localhost:8000 (este ordenador)

- Comprueba FFmpeg.
- Descarga el modelo YOLO si no hay ninguno.
- Genera un certificado autofirmado (la cámara del móvil solo funciona con HTTPS).
- Muestra la dirección que hay que abrir en el móvil.
"""
from __future__ import annotations

import datetime
import ipaddress
import shutil
import subprocess
import sys
import threading
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

from app import config  # noqa: E402
from app.net import HTTP_PORT, HTTPS_PORT, lan_ip, qr_terminal  # noqa: E402

CERT_DIR = ROOT / "certs"


def check_ffmpeg() -> None:
    if shutil.which(config.FFMPEG) and shutil.which(config.FFPROBE):
        return
    print("\n*** Falta FFmpeg ***")
    if sys.platform == "win32":
        print("Instálalo con:  winget install Gyan.FFmpeg   (y vuelve a abrir esta ventana)")
    elif sys.platform == "darwin":
        print("Instálalo con:  brew install ffmpeg   (Homebrew: https://brew.sh)")
    else:
        print("Instálalo con:  sudo apt install ffmpeg")
    sys.exit(1)


def ensure_model() -> None:
    config.ensure_dirs()
    if config.HAS_TORCH or any(config.MODELS_DIR.glob("*.onnx")):
        return
    print("Descargando el modelo de IA (11 MB)...")
    subprocess.run([sys.executable, str(ROOT / "scripts" / "download_models.py")], check=True)


def ensure_cert(ip: str) -> tuple[Path, Path]:
    key, cert = CERT_DIR / "key.pem", CERT_DIR / "cert.pem"
    marker = CERT_DIR / "ip.txt"
    if key.exists() and cert.exists() and marker.exists() and marker.read_text() == ip:
        return key, cert
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from cryptography.x509.oid import NameOID

    CERT_DIR.mkdir(exist_ok=True)
    pk = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Futsal Tracker")])
    now = datetime.datetime.now(datetime.timezone.utc)
    alt = [x509.DNSName("localhost"), x509.IPAddress(ipaddress.ip_address("127.0.0.1"))]
    if ip != "127.0.0.1":
        alt.append(x509.IPAddress(ipaddress.ip_address(ip)))
    c = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(pk.public_key())
         .serial_number(x509.random_serial_number()).not_valid_before(now - datetime.timedelta(days=1))
         .not_valid_after(now + datetime.timedelta(days=825))
         .add_extension(x509.SubjectAlternativeName(alt), critical=False)
         .sign(pk, hashes.SHA256()))
    key.write_bytes(pk.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.TraditionalOpenSSL,
                                     serialization.NoEncryption()))
    cert.write_bytes(c.public_bytes(serialization.Encoding.PEM))
    marker.write_text(ip)
    return key, cert


def main() -> None:
    check_ffmpeg()
    ensure_model()
    ip = lan_ip()
    key, cert = ensure_cert(ip)
    if not config.FRONTEND_DIST.exists():
        print(f"Aviso: no está la app compilada en {config.FRONTEND_DIST} (ejecuta 'npm run build' en frontend/).")

    import uvicorn

    from app.main import app

    app_url = f"http://{ip}:{HTTP_PORT}"
    print("\n" + "=" * 60)
    print("  FUTSAL TRACKER en marcha")
    print()
    print("  APP del móvil: 'Escanear código QR' con este código")
    print(f"  (o escribe {app_url}; también en http://localhost:{HTTP_PORT}/conectar)")
    try:
        print(qr_terminal(app_url))
    except Exception:  # noqa: BLE001 - el QR es una ayuda, no imprescindible
        pass
    print(f"  NAVEGADOR del móvil (sin app):  https://{ip}:{HTTPS_PORT}")
    print(f"  En este ordenador:              http://localhost:{HTTP_PORT}")
    print("  En el navegador, el móvil avisará de que el certificado no es de confianza:")
    print("  iPhone: 'Mostrar detalles' > 'visitar este sitio web'.")
    print("  Android: 'Configuración avanzada' > 'Acceder'.")
    print("  Para parar: cierra esta ventana o pulsa Ctrl+C.")
    print("=" * 60 + "\n")

    http = uvicorn.Server(uvicorn.Config(app, host="0.0.0.0", port=HTTP_PORT, log_level="warning"))
    threading.Thread(target=http.run, daemon=True).start()
    uvicorn.run(app, host="0.0.0.0", port=HTTPS_PORT, ssl_keyfile=str(key), ssl_certfile=str(cert),
                log_level="warning")


if __name__ == "__main__":
    main()
