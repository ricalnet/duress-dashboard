# Duress Dashboard

<p align="center">
  <strong>A self-hosted, one-tap emergency kill switch for your digital identity.</strong>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPLv3-blue.svg" alt="License"></a>
  <a href="#"><img src="https://img.shields.io/badge/platform-Linux%20%7C%20Raspberry%20Pi-green" alt="Platform"></a>
  <a href="#"><img src="https://img.shields.io/badge/runtime-Podman%20Rootless-orange" alt="Runtime"></a>
</p>

Duress Dashboard allows at-risk individuals (activists, journalists, advocacy teams) to instantly disable their accounts across multiple services when under duress. Sign in via Authentik, press one button, and your account is disabled across Authentik, Nextcloud, Matrix Synapse, and Vaultwarden. Sessions are revoked, and your administrator is alerted.

Only an administrator holding your specific recovery secret can restore access.

![Mobile Light Theme](docs/preview/ui-terang.png)
![Desktop Dark Theme](docs/preview/ui-desktop-gelap.png)

---

## 🛡️ Why This Exists

If your device is seized or you are coerced into handing over access, you may have only seconds. Cutting off server-side access prevents an attacker from:

1. Signing in again using copied sessions.
2. Syncing new data to the compromised device.
3. Accessing historical data stored on the server.

The interface is designed for high-stress usability: large targets, no confirmation dialogs, and immediate feedback.

### ⚠️ Scope of Protection

| ✅ It Does                                                      | ❌ It Does Not                                               |
| :-------------------------------------------------------------- | :----------------------------------------------------------- |
| Disable accounts in Authentik, Nextcloud, Matrix, & Vaultwarden | Wipe local device data or lock the physical hardware         |
| Revoke active sessions and API tokens                           | Delete data already synced to the device (offline caches)    |
| Retry failed actions & alert admin on permanent failure         | Hide your usage from network observers or device controllers |
| Maintain a tamper-evident audit log (no IPs)                    | Protect you if the host server itself is compromised         |
| Require admin + recovery secret for restoration                 | Replace disk encryption, strong passwords, or legal counsel  |

---

## 🏗️ Architecture

The system uses a privilege-separated architecture to minimize the attack surface.

```mermaid
flowchart TD
    Browser["Browser"] -->|HTTPS| Caddy["Reverse Proxy (Caddy)"]
    Caddy --> duress_app["duress_app"]
    duress_app -->|OIDC + API| Authentik["Authentik<br/>(SSO + API token)"]

    subgraph back["Network: Back (Internal, No Egress)"]
        duress_bridge["duress_bridge<br/>(Sidecar, No Host Port)<br/>Protected by Bearer Token"]
    end

    duress_app --> back

    duress_bridge -->|podman.sock| Nextcloud["Nextcloud<br/>occ user:disable<br/>auth-tokens:delete"]
    duress_bridge -->|Admin API| Synapse["Matrix Synapse<br/>Lock Account (Optional)"]
    duress_bridge -->|Admin API| Vaultwarden["Vaultwarden<br/>Disable + Deauth (Optional)"]

    duress_app -->|Alert| ntfy["ntfy Server<br/>(Admin Notifications)"]
    duress_bridge -->|Alert| ntfy

    subgraph integr["Network: Integr"]
        Synapse
        Vaultwarden
    end

    duress_bridge --> integr

    subgraph front["Network: Front"]
        Caddy
    end

    duress_app --> front

    subgraph audit["Audit Logs (Volumes)"]
        audit_app["App Audit Log<br/>Hash-chained, Optional HMAC<br/>No IP Addresses"]
        audit_bridge["Bridge Audit Log<br/>Separate Chain"]
    end

    duress_app -.->|Append-only| audit_app
    duress_bridge -.->|Append-only| audit_bridge
```

- `duress_app`: Faces the internet. Handles OIDC authentication and UI. Has no access to Podman sockets or admin tokens.
- `duress_bridge`: Internal sidecar. Holds privileged access (Podman socket, Admin APIs). Accepts only narrow, validated operations.
- Security: The account to be disabled is derived strictly from the server-side session, never from client input.

---

## ✨ Key Features

| Feature                 | Description                                                                                                                 |
| :---------------------- | :-------------------------------------------------------------------------------------------------------------------------- |
| Narrow Blast Radius     | Self-disable only. Includes per-user rate limiting, CSRF protection, and OIDC with PKCE.                                    |
| Privilege Separation    | App and Bridge run on segmented networks. Containers are read-only with dropped capabilities.                               |
| Resilient Execution     | Partial failures trigger a retry queue with exponential backoff. Admins are alerted if retries are exhausted.               |
| Fail-Closed Matching    | Vaultwarden accounts are matched by email only if the match is unambiguous to prevent accidental locking of other users.    |
| Tamper-Evident Auditing | Append-only, hash-chained logs (optional HMAC). No IP addresses logged. Configurable retention.                             |
| Real-time Alerts        | [ntfy](https://ntfy.sh) notifications for button presses, partial failures, retries, and recoveries.                        |
| Admin Tooling           | Includes `verify.sh`, `coverage.sh`, `lockdown.sh` (admin-initiated disable), and `recover.sh` (gated by recovery secrets). |

---

## 📋 Requirements

- Host: Linux with rootless Podman and `podman-compose` (optimized for Raspberry Pi or small VPS).
- Identity Provider: [Authentik](https://goauthentik.io) with an OIDC provider and Service Account API token.
- Target Services:
  - Nextcloud: Running in a container (Bridge uses `occ`).
    - 📖 [Guide: Integrating Nextcloud with Authentik via OIDC](https://docs.ricalnet.my.id/posts/panduan-integrasi-nextcloud-dengan-authentik-via-oidc/)
  - Matrix Synapse (Optional): Version 1.91+ required for account locking.
    - 📖 [Guide: Integrating Synapse with Authentik for SSO](https://docs.ricalnet.my.id/posts/panduan-integrasi-synapse-dengan-authentik-untuk-autentikasi-sso/)
  - Vaultwarden (Optional): Requires Admin Token.
    - 📖 [Guide: Integrating Vaultwarden with Authentik as SSO Provider](https://docs.ricalnet.my.id/posts/panduan-integrasi-vaultwarden-dengan-authentik-sebagai-sso-provider/)
- Infrastructure:
  - Notifications: An ntfy server instance.
    - 📖 [Guide: Running Your Own ntfy Server with Podman](https://docs.ricalnet.my.id/posts/panduan-lengkap-menjalankan-server-ntfy-sendiri-dengan-podman/)
  - Reverse Proxy: TLS termination (Caddy configuration provided).
- Runtime: Node.js 24 (provided via container image).

---

## 🚀 Quick Start

### 1. Clone and Configure

```bash
git clone https://git.ricalnet.my.id/rical/duress-dashboard.git && cd duress-dashboard

# Copy environment files
cp .env.example .env && cp bridge.env.example bridge.env
chmod 600 .env bridge.env

# Edit .env and bridge.env with your specific credentials
# See DEPLOY.md for detailed configuration steps
```

### 2. Deploy

```bash
podman-compose up -d --build
```

### 3. Verify Installation

Run the non-destructive verification script to ensure all components are communicating correctly.

```bash
./verify.sh
```

Expected Output:

```text
== Infrastruktur ==
  [ OK ] socket podman ada (/run/user/1000/podman/podman.sock)
  [ OK ] container duress_app berjalan
  [ OK ] container duress_bridge berjalan
  [ OK ] container nextcloud_app berjalan
  [ OK ] healthz dashboard
  [ OK ] folder /sessions dapat ditulis (sesi bertahan saat restart)
  [ OK ] podman-restart.service aktif (container naik lagi setelah reboot)
  [ OK ] jam tersinkron NTP (timestamp audit dapat dipertanggungjawabkan)
== Authentik ==
  [ OK ] discovery OIDC aplikasi 'duress'
  [ OK ] token API (izin view user)
  [ OK ] izin sesi Authentik (cabut sesi aktif)
  [ OK ] /login mengarah ke Authentik
  [ OK ] tidak ada email ganda di Authentik ({"users":2,"duplicates":0})
== Nextcloud (lewat bridge) ==
  [ OK ] bridge -> occ status
  [ OK ] antrean retry kosong
== Matrix Synapse (lewat bridge) ==
  [ OK ] bridge -> Synapse admin API (token admin valid)
== Vaultwarden (lewat bridge) ==
  [ OK ] bridge -> login panel admin Vaultwarden
== Pengaman pemulihan ==
  [WARN] belum ada rahasia pemulihan terdaftar: recover.sh akan menolak semua pemulihan
  [WARN] 2 pengguna aktif BELUM punya rahasia pemulihan (hanya bisa dipulihkan lewat break-glass): tester test_user
== Sesi dan tampilan ==
  [ OK ] masa sesi dashboard 720 menit
  [WARN] BASE_URL memuat kata 'duress': nama host terlihat di riwayat peramban dan log sertifikat
  [ OK ] judul halaman: 'Akun'
== Notifikasi (ntfy) ==
  [ OK ] ntfy terjangkau (https://notify.ricalnet.my.id/v1/health)
  [INFO] kirim pesan uji dengan: ./monitor.sh --test
== Log audit ==
  [ OK ] folder /audit dapat ditulis
  [ OK ] rantai audit utuh: OK 2 entri di 1 berkas; head=9ba4aec...; 2 HMAC valid
  [INFO] retensi: 3 hari (0 = tanpa batas)
  [ OK ] rantai audit bridge utuh: OK 2 entri di 1 berkas; head=eec58e9...; 2 HMAC valid

Semua pemeriksaan lolos.
```

Once verified, access the dashboard at `https://your-domain.com`.

---

## 🔒 Security Model & Limitations

| Area            | Detail                                                                                                                                                                                                                                 |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Host Control    | Anyone with root/access to the host can bypass recovery checks and read secrets. The "break-glass" recovery path is logged and alerted but not technically prevented. Policy Recommendation: Require two-person approval for recovery. |
| Podman Socket   | The bridge requires the Podman socket, which grants full control over the user's containers. This risk is mitigated by internal networking, bearer tokens, and strict input validation, but not eliminated.                            |
| Audit Integrity | The audit chain is tamper-evident, not tamper-proof. Keep an off-host copy of the chain head and HMAC key.                                                                                                                             |
| API Stability   | Matrix and Vaultwarden integrations use admin endpoints that are not guaranteed stable public APIs. Re-test after every upgrade.                                                                                                       |
| Availability    | If the host is down, the button will not work. Monitor `/healthz` externally.                                                                                                                                                          |

---

## ⚖️ Responsible Use

This software locks users out of their own accounts. It is designed for high-stakes scenarios.

1. Test Thoroughly: Use dedicated test accounts before deploying for real users.
2. Read the Runbook: Understand the operational procedures (`RUNBOOK.md`).
3. Backups: Keep off-host backups of configuration and audit logs.
4. User Education: Ensure every user understands exactly what the button does (and does not do).

_This software is provided "as is", without warranty of any kind._

---

## 🐞 Reporting Vulnerabilities

Please report security issues privately by emailing [security@ricalnet.my.id](mailto:security@ricalnet.my.id). Do not open public issues for security vulnerabilities.

## 🤝 Contributing

Issues and Pull Requests are welcome.

- Keep changes small and focused.
- Run `./verify.sh` against a test deployment before submitting.

## 📄 License

See the [LICENSE](LICENSE) file for the full text of the license.

---

For comprehensive documentation, deployment guides, and troubleshooting, please visit the [Project Wiki](https://git.ricalnet.my.id/rical/duress-dashboard/wiki/?action=_pages).
