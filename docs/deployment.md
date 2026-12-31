# Deployment and connection setup

The app runs on your hardware. Your Mac/Pi needs access to Plex, IPTV, Drive and any mounted share; the Tesla needs access to the app's public HTTPS address. TesPlay supplies its own owner login and encrypted credentials; an optional access gateway can add another login layer.

## First installation

Start with the [Docker or native quick start](../README.md#quick-start). Copy `.env.example` to a private `.env`, start the app, and create the owner using the setup code printed in the server output. Keep the host running while using TesPlay.

The default local address is `http://127.0.0.1:4174`. For phone and Tesla access, configure your own reachable HTTPS origin and set `PUBLIC_URL` to it. `media.example.com` throughout this guide is a placeholder for your hostname.

Compose mounts application data at `/app/data` in a persistent volume and mounts the host folder selected by `MEDIA_DIR` read-only at `/media`. Keep your database, encryption key, environment file and tunnel credentials outside source control.

Cloudflare Tunnel and Access are optional. Use your chosen HTTPS reverse proxy or tunnel; if you enable an additional access layer, both the phone and the vehicle browser must complete it.

## Environment settings

| Variable                  | Meaning                                                                                                                                                       |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HOST`, `PORT`            | Native defaults: `127.0.0.1`, `4174`. Compose uses `0.0.0.0` inside the container while publishing loopback only.                                             |
| `DATA_DIR`                | Native SQLite/key directory. Compose fixes it to `/app/data` in the named volume.                                                                             |
| `PUBLIC_URL`              | Exact browser origin, with no path. Use `https://media.example.com` publicly. Also controls OAuth redirect and secure cookies.                            |
| `TRUST_PROXY`             | `0` for direct local access. `1` for the single trusted connector described here. Do not use a blanket trust setting for an exposed origin.                   |
| `SETUP_TOKEN`             | Optional secret first-owner code. If omitted, read the generated code from the console. It is not a replacement for the owner password.                       |
| `ENCRYPTION_KEY`          | Optional 64-hex-character key. Omit to use the generated binary `encryption.key` file. Changing it without migrating data makes saved credentials unreadable. |
| `SERVER_NAME`             | Display name returned by server settings.                                                                                                                     |
| `REMOTE_ENABLED`          | Set `false` to disable phone pairing.                                                                                                                         |
| `MEDIA_DIR`               | Compose-only host media directory; must exist. It is mounted read-only at `/media`.                                                                           |
| `APP_HOST_PORT`           | Compose loopback port, default `4174`. Use a different port when a development server already occupies it. The app still listens on `4174` inside Docker. |
| `GOOGLE_DEVICE_CLIENT_ID`, `GOOGLE_DEVICE_CLIENT_SECRET` | Optional Google "TVs and Limited Input devices" client for [Sign in with Google on the car screen](#sign-in-with-google-on-the-car-screen). Leave empty to hide that option. |
| `TRANSCODE_DIR`           | Scratch directory for server repackaging and conversion. Compose sets `/transcode`, a 1 GiB tmpfs owned by the `node` user. Native default: the OS temporary directory. |
| `TRANSCODE_SCRATCH_BYTES` | Scratch budget in bytes, default 1 GiB. Compose sets 768 MiB so FFmpeg stops before the tmpfs fills. The tmpfs uses container memory; lower both on small hosts. |
| `CLOUDFLARE_TUNNEL_TOKEN` | Optional Compose connector token, stored only in your private `.env`. Do not paste it into screenshots or issue reports.                                      |

`YOUTUBE_ENABLED` defaults to `false` for native installs. The optional Compose `youtube` profile supplies the internal resolver; the default app image has no yt-dlp installed. See [resolver setup](../README.md#optional-youtube-resolver) for the commands and version pin. YouTube playback uses TesPlayer only and requires the resolver to be available. `YOUTUBE_MAX_HEIGHT` (480, 720 or 1080) sets the picture-size limit for every screen; leave it unset to use 720p, or 1080p on screens classed as newer.

The Docker resolver keeps yt-dlp up to date by itself. `YT_DLP_VERSION` is the version it starts with. Once a day it looks for a newer one, checks it against the checksum PyPI lists, tests it and stores it in the `yt-dlp-versions` volume, which needs no backup. A version must be at least a day old. If the test fails, the working version stays. This needs outbound access to pypi.org and files.pythonhosted.org. Set `YT_DLP_AUTO_UPDATE=false` to stay on the built-in version. The other packages yt-dlp uses stay at the version in the image; renew them now and then with `docker compose --profile youtube build --no-cache youtube`. Native installs are not updated.

Channel logos need outbound access to GitHub and iptv-org. Without it, channels keep the logo from your list.

Hardware video encoding is used only when the container can see a GPU device. Docker Desktop on a Mac has none, so conversion uses libx264. On a Linux host with Intel or AMD graphics, add `devices: ["/dev/dri:/dev/dri"]` to the `app` service and give the `node` user access to the render group; the server then picks VAAPI or QSV when the policy's hardware acceleration is `auto`.

The TMDB key for Discover, posters and title logos is entered by the owner in **Settings → Online services**. A native install can set `TMDB_API_KEY` in `.env` instead, and that value wins. The supplied Compose file does not pass it to the container. The OpenSubtitles key and account are entered in **Settings → Online services** only.

Converting HDR colours for normal screens needs an FFmpeg built with the `zscale` and `tonemap` filters.

No credentials are present in `.env.example`. Enter provider credentials through the protected app, not in frontend source files.

## Upgrading an older Docker installation

TesPlay used to be called Aperture. Older installations keep their data in a Docker volume named `aperture-data`; new ones use `tesplay`. Docker can't rename a volume. If your `.env` says `DATA_VOLUME_NAME=aperture-data`, as earlier copies of `.env.example` did, nothing changes and you can update as usual. If that line is missing, add it, or copy your data as shown below. Otherwise TesPlay starts with an empty volume and asks you to create an owner. Your data is still in the old volume.

To move your data to the new name, back up first and stop the old containers. Add your usual `--env-file`, and use the project name that `docker compose ls` shows:

```sh
docker compose -p aperture --profile youtube --profile tunnel down
```

Then copy the volume:

```sh
docker volume create tesplay
docker run --rm -v aperture-data:/from:ro -v tesplay:/to node:22-bookworm-slim cp -a /from/. /to/
```

Set `DATA_VOLUME_NAME=tesplay` in your `.env`. If `COMPOSE_PROJECT_NAME` is set, change it to `tesplay`. Start TesPlay with `docker compose up -d --build`, adding `--profile youtube` or `--profile tunnel` for each optional service you use. Delete the old volume only after you have checked that your accounts and sources are there.

On its first start TesPlay renames the database file from `aperture.sqlite` to `tesplay.sqlite`. Everyone stays signed in. An older TesPlay version can't find the renamed file, so to go back, use the old volume or your backup.

## Upgrading to 0.3.0

Back up first. Rebuild `app` and `youtube` together, because the new app sends options an older resolver rejects:

```sh
docker compose --profile youtube up -d --build
```

Leave out `--profile youtube` if you do not use YouTube playback, and add `--profile tunnel` if you use the tunnel. If your `.env` sets `YT_DLP_VERSION`, change it to `2026.12.12`. Then refresh M3U playlists once to pick up their catch-up details.

## Reconnect expired YouTube authorization

If Google expires or revokes the saved authorization, subscriptions, playlists and the personal feed require another Google sign-in. TesPlay reports this as HTTP 409 with a reconnect message; it is not a resolver or server outage. Open **Settings → Sources**, find the existing YouTube connection, and choose **Reconnect Google**. Keep the existing connection so its starred channels, watch playlist and history continue to use the same ID. If the message instead identifies invalid OAuth client settings, correct the client ID and secret there before reconnecting.

Public video playback uses the separate optional resolver. A working resolver health check or a successful sample video resolution does not verify Google account authorization.

## Your public hostname and Cloudflare Access

This repository does not provision DNS, Cloudflare Access, a tunnel, or certificates. Replace `media.example.com` with your own hostname and configure your chosen access policy. Reuse an existing connector when possible; do not launch multiple replicas pointed at different data stores under one hostname.

For a native process:

1. Change `.env` to `PUBLIC_URL=https://media.example.com` and `TRUST_PROXY=1`. With `TRUST_PROXY=0` behind a tunnel or proxy, every visitor seems to come from the same address, so wrong passwords from one person can block password sign-in for everyone. TesPlay prints a warning at start-up when `PUBLIC_URL` uses HTTPS and `TRUST_PROXY` is not set.
2. Keep `HOST=127.0.0.1` and `PORT=4174`.
3. In the existing tunnel's published application route, use `http://127.0.0.1:4174` when its connector runs on the same host.
4. Start/restart the app with `node --env-file=.env server/index.js`.
5. Run the existing connector normally. If it has not been installed, install/configure it separately using the official [Cloudflare Tunnel documentation](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/). No installer is run by this project.

For the optional Compose connector:

1. Use the same HTTPS `PUBLIC_URL` and `TRUST_PROXY=1` in `.env`.
2. Put the token for the intended remotely managed tunnel in `CLOUDFLARE_TUNNEL_TOKEN`. Keep `.env` mode `600`. The app container never receives this token.
3. The tunnel's route must use `http://app:4174` because `app` is its neighbor on the Compose network. Do not use `localhost` inside the connector container.
4. Retain the hostname's Access policy. This Compose file does not change it.
5. Start the optional profile:

```sh
docker compose --profile tunnel up -d --build
# Add --profile youtube before up to enable the optional YouTube resolver.
docker compose logs app
```

`cloudflared` receives its token through the documented `TUNNEL_TOKEN` environment variable. Native installations can instead use `cloudflared tunnel --no-autoupdate run --token-file /absolute/private/path/tunnel-token` with a protected token file; `--token-file` requires cloudflared 2025.4.0 or later. See [official run parameters](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/run-parameters/). The default image is pinned to one version and digest, and so is the Node image the app is built on, so a rebuild gives you the versions this release was tested with. Set `CLOUDFLARED_IMAGE` or `NODE_IMAGE` to a newer version yourself when a security update comes out before the next TesPlay release.

Visit the HTTPS hostname, complete any configured access-gateway login, and then sign in or create the TesPlay owner with the console setup code. Once `PUBLIC_URL` is HTTPS, use the HTTPS URL for authenticated browsing: an ordinary HTTP origin cannot send its secure session cookie. `/api/health` remains available locally for process checks.

Keep API responses, playlists, protected artwork and media paths out of any custom public cache rules. When troubleshooting, determine whether an error page came from Access, the app or the upstream provider before changing anything. Do not disable Access to fix an OAuth or playback issue.

## Google Drive OAuth

Drive needs an OAuth **Web application** client that belongs to your Google Cloud project. Enable the Drive API, configure the consent screen/audience for your account, and add your account as a test user when the consent app is in testing.

Set this exact authorized redirect URI for public use:

```text
https://media.example.com/api/drive/callback
```

For local-only testing, use the exact local `PUBLIC_URL` plus `/api/drive/callback` instead; it is a separate authorized redirect URI. The origin used to start authorization must match the origin of the callback so the owner session can be checked.

In TesPlay, add Drive with `clientId`, `clientSecret` and optional `folderId`, then choose its Google authorization action. Accept the read-only Drive consent on Google's own page. Tokens and the client secret are saved encrypted on the host. This uses `drive.readonly`, which can read the account's Drive files; a folder ID narrows the app's browsing, not the scope of Google's grant. Google's scope classification and applicable verification/audience limits still apply. See [Drive scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth) and [web-server OAuth setup](https://developers.google.com/identity/protocols/oauth2/web-server).

Authorize from a browser that has completed TesPlay sign-in and any configured access-gateway login. The callback is a browser redirect, not a Google server webhook, so the existing Access layer can remain in place. If consent is revoked or a refresh token expires, reconnect using the same setup. Docs and Google-native files are not converted into playable video.

## Plex and network files

Plex authorization uses a PIN approved on Plex's site. After approval, pick a discovered server address that **the TesPlay host** can reach. A local LAN address is suitable even when the Tesla is on cellular, since TesPlay relays playback. A cloud metadata address or loopback URL is intentionally rejected. Do not disable TLS validation for a server with a bad certificate; use its correct address/certificate.

Choose the Plex Home profile separately from the TesPlay household profile. A protected Plex profile requires its PIN. Profile-specific Plex tokens are associated with the selected TesPlay profile. Real Plex account/server testing remains necessary, including managed users and any Plex-side transcoding requirements.

For SMB, mount the share with the host operating system. Add its local mount point to TesPlay, or configure `MEDIA_DIR` so Docker exposes that folder at `/media`. The server must be able to list/read it, and the mount must survive host restarts. No SMB username/password is requested by the app. Missing mounts can look like empty libraries; check the OS mount before changing app credentials.

## Sign in with Google on the car screen

The screen can show a QR to `https://www.google.com/device` with the code filled in. You approve on your phone and the screen signs in to the TesPlay account linked to that Google address. The same approval gives TesPlay read access to that account's YouTube subscriptions and playlists, so no YouTube web client or redirect URI is needed.

One-time setup in Google Cloud Console, in the project you use for TesPlay:

1. Enable **YouTube Data API v3** (APIs & Services → Library).
2. Configure the OAuth consent screen (Google Auth Platform → Branding and Audience). Add the scopes `openid`, `email`, `profile` and `https://www.googleapis.com/auth/youtube.readonly`.
3. Create an OAuth client of type **TVs and Limited Input devices** (Clients → Create client). It has no redirect URIs.
4. Put its ID and secret in your private `.env` as `GOOGLE_DEVICE_CLIENT_ID` and `GOOGLE_DEVICE_CLIENT_SECRET`, then restart TesPlay (`docker compose up -d`).
5. Publish the app (Audience → **Publish app**, status *In production*). While it stays in *Testing*, only listed test users can sign in and Google expires refresh tokens after 7 days, which breaks the YouTube connection weekly. An unverified production app shows Google's "unverified app" warning to users; for a household that is expected, and YouTube read-only is a sensitive scope, so verification is only worth doing if you want the warning gone.

Then link each person's Google address to their TesPlay account: **Settings → Household accounts**, choose the person, **Link Google** (owner only). Google addresses that are not linked are refused, and TesPlay never matches on the account's own email field. Removing a link stops future Google sign-ins for that account; existing sessions stay until they expire or are removed under **Settings → Account and devices → Signed-in screens**.

Each sign-in with the YouTube permission creates or updates one YouTube connection for that account, marked as coming from device sign-in. Existing API-key or web-OAuth YouTube connections are left alone. If Google revokes the grant, sign in with Google on the screen again to renew it.

## Add sources from a phone with a setup code

The owner's screen can show a QR to `PUBLIC_URL/connect?c=CODE`. The phone opening it needs no TesPlay login: it can add one Xtream, M3U (by URL), Plex, Jellyfin, Emby or Silo source, and the screen picks it up as soon as it is saved. Codes are 8 characters, expire after 10 minutes and work once. Codes from household members' screens cannot add sources.

For Plex, the phone can sign in with a Plex PIN instead of typing a token. Plex sends the phone back to the setup page afterwards, so `PUBLIC_URL` must be reachable from the phone.

If an access layer such as Cloudflare Access sits in front of TesPlay, the phone must pass it before it reaches `/connect` and `/api/connect/*`. Leave those paths behind the access policy unless you deliberately want code-only access.

## Reset a forgotten password

The owner resets household members' passwords in **Settings → Household accounts**. To reset any account's password from the server, the owner's included, run the reset script where TesPlay's data lives:

```sh
docker compose exec app node scripts/reset-password.mjs <username or email>
```

It prints a generated password once and signs that account out on every device. To choose the password yourself, pipe it in with `--stdin`, for example `printf '%s' 'new password' | docker compose exec -T app node scripts/reset-password.mjs <username> --stdin`. It needs at least 12 characters. On a native installation, run `node scripts/reset-password.mjs <username>` with `DATA_DIR` set to TesPlay's data folder.

Signed-in accounts can also change their own password under **Settings → Account and devices → Password**. The page opens on the phone, asks for the current one and signs out the account's other browsers.

## Backups and moving hosts

Use `scripts/backup.mjs` rather than copying a live SQLite file alone: recent transactions may be in its WAL file. The helper uses SQLite `VACUUM INTO` and saves the matching encryption key. It does not copy media files, OS mount credentials, Cloudflare connector credentials or `.env`.

For Docker, create the consistent snapshot within the persistent volume, then copy it to your private backup location:

```sh
docker compose exec app node scripts/backup.mjs /app/data /app/data/backups
mkdir -p backups
docker compose cp app:/app/data/backups/. ./backups/
chmod -R go-rwx backups
```

Copy the completed backup off the host to storage you control. If you supplied `ENCRYPTION_KEY`, the helper records it in `encryption-key.hex`; otherwise it includes `encryption.key`. Backups contain sensitive data even though the database itself encrypts connection configuration.

To restore:

1. Stop the app and connector before replacing data. Preserve the previous data directory/volume so you can roll back.
2. Restore the snapshot's `tesplay.sqlite` (`aperture.sqlite` in older backups) into an **empty** data directory, together with `encryption.key`. If `backup.json` says `environment`, restore `encryption-key.hex` as the exact `ENCRYPTION_KEY` value in the private environment instead.
3. Do not combine the restored database with old `-wal` or `-shm` files. The snapshot is self-contained.
4. Make restored directories/files readable and writable by the service user only. The Docker image uses the `node` account (UID 1000); ensure restored volume ownership is correct before starting it.
5. Carry over the required `.env` settings, use the new host's media mount paths, and point the existing connector at that host.
6. Start the app and verify login, saved connections and playback. A restored active session may still be valid; normal expiry continues.

Keep the old service stopped once the new one serves the hostname. Two live SQLite installations behind the same tunnel would have different sessions and library state.

## Acceptance check

### Browser console and Cloudflare Access

Production sends a fresh CSP nonce for each HTML response, allows Cloudflare's analytics beacon, and permits TesPlayer's generated blob worker/worklet scripts. Arbitrary inline scripts remain blocked. Cloudflare JavaScript Detections can read the nonce from the CSP header when injecting its own script. Keep the application's CSP response header intact rather than adding a second, more restrictive policy in Cloudflare.

TesPlay API and player requests send `X-Requested-With: XMLHttpRequest`. Cloudflare Access uses this header to return HTTP 401 for an expired session instead of redirecting an API request to its cross-origin login page. Reload the screen when prompted to authenticate again. This does not change Access policies, the identity provider or session duration. See [Access session management](https://developers.cloudflare.com/cloudflare-one/access-controls/access-settings/session-management/) and [JavaScript Detections with CSP](https://developers.cloudflare.com/cloudflare-challenges/challenge-types/javascript-detections/).

Unavailable provider artwork receives a neutral placeholder cached privately for five minutes. If a provider's image hostname no longer resolves, request updated artwork URLs from that provider; changing Cloudflare CORS settings will not restore those images.

Use your own authorized accounts to check a new installation. See the [maintainer-tested vehicles](compatibility.md) for reported hardware results; verify your own provider and network configuration separately.

- Restart the app and confirm the owner, connections, lists and progress survive.
- Through the protected HTTPS address, verify Access then TesPlay login on the phone and the parked Tesla.
- Play a known browser-compatible local file; seek forward and resume after reopening it.
- Play one Xtream live channel, one VOD film and one series episode; inspect EPG where the provider supplies it.
- Approve Plex, choose the correct server, test an ordinary and a protected Home profile, and verify their libraries differ as expected.
- Authorize Drive, browse the configured folder and play an owned compatible media file.
- Pair the phone under the same owner account; test play/pause, seeking and volume.
- Test the intended MCU/browser and cellular connection. A 2026 Model 3 result does not certify older MCU1/MCU2 cars or a different firmware version.

Use the browser's normal fullscreen controls while parked. Firmware determines how much system UI can be hidden. The app cannot reliably infer gear from a regular web page; it does not claim a vehicle safety interlock.

## YouTube OAuth and phone QR setup

YouTube supports a saved Data API key or an OAuth web client with the YouTube Data API enabled. Register `https://media.example.com/api/youtube/callback` alongside the separate Drive callback when using the same Google Cloud project. Save the client ID and secret on the YouTube source in **Settings → Sources**, select Google OAuth and authorize on your phone. Offline tokens are encrypted and refreshed server-side. Google may still require fresh consent after revocation, token expiry, client changes or OAuth testing-mode limits. See [Google’s YouTube OAuth guide](https://developers.google.com/youtube/v3/guides/auth/server-side-web-apps).

Open YouTube from the main navigation for subscriptions, channel uploads, playlists, search and profile-specific watch history. Edit your existing YouTube connection and choose Google OAuth to unlock account subscriptions and private playlists; a Data API key can only browse public content. Both channel and subscription lists have pagination. The suggestions feed draws from subscriptions, includes only starred subscriptions and orders uploads newest first. Google's API does not expose account watch history; the history displayed here records watches inside TesPlay. Your YouTube Home suggestions are available after a separate sign-in on the YouTube page. That sign-in is not an official Google integration and can stop working without notice. See [subscriptions authorization](https://developers.google.com/youtube/v3/docs/subscriptions/list) and [YouTube API changes](https://developers.google.com/youtube/v3/revision_history).

QR login and setup must use the phone-reachable `PUBLIC_URL`. Localhost QR codes work only on the host computer; the UI explains this. Cloudflare Access and TesPlay login remain separate checks. Every login QR has a five-minute lifetime, explicit confirmation on an authenticated phone, and redemption restricted to the browser that created it. QR images are generated locally.

## Usernames and phone content selection

New accounts use a username (3–40 letters/numbers/dots/underscores/hyphens) and password; email is not required and no email service is implied. Existing installations receive unique usernames derived from their existing email names, while their original email/password sign-in remains valid. The migration preserves user IDs, passwords, profiles, sessions, encrypted connections and sharing grants.

Scan the screen’s remote QR from any phone browser; no TesPlay username/password is required. The five-minute, single-use QR grants remote access to that screen and profile. The remote cannot manage accounts, connections, or other browser authorizations. A browser already signed into the same account can select an available screen directly without a QR; when exactly one screen is online it connects automatically. The screen’s profile is selected for the remote, and its assignment is remembered across page and server restarts. Use **Use as browser** on an account-authorized remote to return to ordinary browsing.

**Settings → Account and devices → Signed-in screens** lists the account’s browsers with their last activity and a way to sign each one out. Removing the current browser signs it out. Removing a screen also revokes the guest remote sessions authorized through its QR codes. Separate account logins keep their account access, while the removed screen becomes unavailable. Existing full sign-in/setup QR codes still require explicit approval on an account-authorized browser. The existing outer Cloudflare Access policy remains in place.

Tap Enable playback on the screen if this browser needs a sound gesture. On the phone, choose Browse content for this screen, then use any permitted library and select a video. The connected banner provides the controls and Disconnect actions. Each screen has its own room and playback instance.

The player can load an `.srt` or `.vtt` file, or search OpenSubtitles. Add M3U playlists by URL or by pasting their content under **Settings → Sources**. A browser-managed local-file warning cannot be dismissed or its administrator policy changed by a website.

## Normal Tesla browser visibility

Tesla-identified browsers use a smaller decoded-video queue (8 frames instead of 24) and a shorter audio/lookahead buffer to reduce memory retained while the camera or another app is visible. This preserves the media engine and audio behavior; minimizing does not navigate, reload, sign out, or destroy the player. On page/visibility restoration, an open player dialog is shown again if the browser dropped its native dialog state. The HTML shell also displays TesPlay and a reload link if startup JavaScript cannot load.

The normal-browser blank-page report has not been reproduced in an actual Tesla. These changes reduce graphics memory pressure and handle native-dialog restoration; they do not establish the original cause. Vehicle firmware can terminate or replace a browser process, which a website cannot prevent. Verify minimizing and returning from the reverse camera in the actual car and record whether its address bar retains the TesPlay URL.
