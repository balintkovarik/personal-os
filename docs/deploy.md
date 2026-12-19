# Deploying to the server

How to put personal-os on a fresh VPS (Debian 13 recommended), move the training data there, and install the app on an iPhone. Steps marked **(by hand)** need you: accounts, payments, DNS and secrets.

What runs on the server: `docker compose --profile server` starts

- `db`: Postgres, bound to 127.0.0.1 only;
- `app`: the API plus the built web app, reachable only inside the Docker network;
- `caddy`: HTTPS on ports 80/443, with a certificate it gets and renews on its own.

## 1. Server basics

1. **(by hand)** Buy the VPS. Choose Debian, add your SSH public key, and note the IP address.
2. **(by hand)** DNS: add an `A` record for the app's domain (e.g. `train.example.com`) pointing at the server's IP. Add an `AAAA` record too if the server has IPv6.
3. Log in as root once (with the SSH key), then:

   ```sh
   apt update && apt upgrade -y && apt install -y sudo ufw unattended-upgrades cron rclone git curl ca-certificates
   adduser --disabled-password --gecos "" deploy && usermod -aG sudo deploy
   echo "deploy ALL=(ALL) NOPASSWD:ALL" > /etc/sudoers.d/90-deploy && chmod 440 /etc/sudoers.d/90-deploy
   mkdir -p /home/deploy/.ssh && cp ~/.ssh/authorized_keys /home/deploy/.ssh/ && chown -R deploy: /home/deploy/.ssh && chmod 700 /home/deploy/.ssh
   ```

   `deploy` has no password, so it can only sign in with the key; sudo is passwordless for that reason. **In a second terminal, check that `ssh deploy@<ip>` and `sudo whoami` work before locking root out.** Then, as `deploy`:

   ```sh
   # the 00- prefix makes this file win over any other drop-in
   printf 'PermitRootLogin no\nPasswordAuthentication no\nKbdInteractiveAuthentication no\n' | sudo tee /etc/ssh/sshd_config.d/00-hardening.conf
   sudo sshd -t && sudo systemctl restart ssh
   sudo ufw default deny incoming && sudo ufw allow OpenSSH && sudo ufw allow 80,443/tcp && sudo ufw allow 443/udp && sudo ufw --force enable
   curl -fsSL https://get.docker.com | sudo sh && sudo usermod -aG docker deploy
   ```

   On a 1 GB server, add swap so image builds do not run out of memory:

   ```sh
   sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
   echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
   echo 'vm.swappiness=10' | sudo tee /etc/sysctl.d/99-swap.conf
   ```

   Automatic security updates are on by default once `unattended-upgrades` is installed (it does not reboot by itself). Docker bypasses ufw for published ports. Only Caddy publishes ports to the world; the database port is bound to 127.0.0.1.

4. **(by hand, recommended)** Install Tailscale (`curl -fsSL https://tailscale.com/install.sh | sh && tailscale up`). Once SSH over Tailscale works, close public SSH with `ufw delete allow OpenSSH` and `ufw allow in on tailscale0`.

## 2. App

As `deploy`:

```sh
sudo mkdir -p /opt/personal-os && sudo chown deploy: /opt/personal-os
git clone https://github.com/balintkovarik/personal-os.git /opt/personal-os && cd /opt/personal-os
cp .env.example .env && chmod 600 .env
```

**(by hand)** Fill in `.env`:

- `DOMAIN`: the app's domain;
- `POSTGRES_PASSWORD`: a new long random password, also used in `DATABASE_URL`;
- `AGE_RECIPIENT`: the backup public key (see step 4).

```sh
docker compose --profile server up -d --build
docker compose --profile server run --rm app pos migrate
```

Open `https://<DOMAIN>/api/health`: it should answer `{"ok":true}`.

## 3. Move the data

The local database is the source of truth: it holds the RepCount import plus everything the app has changed. Copy it across whole.

On your Mac:

```sh
docker compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > backups/move-$(date +%Y%m%d).dump
scp backups/move-YYYYMMDD.dump deploy@<server>:/tmp/
```

On the server, into the freshly migrated, still empty database:

```sh
cd /opt/personal-os
docker compose exec -T db sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists --no-owner' < /tmp/move-YYYYMMDD.dump
rm /tmp/move-YYYYMMDD.dump
docker compose --profile server run --rm app pos migrate        # applies anything newer than the dump
docker compose --profile server run --rm app pos prs | head      # spot-check against the Mac
```

Alternative: import the original RepCount CSV on the server with `pos import repcount`. This loses nothing from RepCount, but it does lose any edits made in the app locally.

**(by hand)** Create your login **after** the data move: restoring the dump replaces every table, users included. Use at least 12 characters, and keep the password in your password manager. Run it on the server, in `/opt/personal-os` (or from your Mac with `ssh -t deploy@<server> 'cd /opt/personal-os && docker compose --profile server exec app pos user <username>'`):

```sh
docker compose --profile server exec app pos user <username>
```

Running it again sets a new password and signs out every device.

## 4. Backups

0. Backups can be encrypted to more than one key: put several public keys in `AGE_RECIPIENT`, separated by commas, and any one private key restores them. A good setup is one key in your password manager (disaster recovery) and one in a file on your Mac (`~/.config/personal-os/age-restore-key.txt`, mode 600) that you use for the regular restore test.
1. **(by hand)** On your Mac, run `age-keygen -o age-key.txt` (use `age-keygen -pq` for a post-quantum key; that needs age 1.3 or newer, and Debian's packaged age is older, so install the release binary from github.com/FiloSottile/age on the server instead of `apt install age`). Store the private key in your password manager, then delete the file. Put the printed public key (`age1…`) in the server's `.env` as `AGE_RECIPIENT`.
2. **(by hand, recommended)** Send backups off the server, e.g. to your personal Google Drive (use a personal account, not a company one). rclone cannot open a browser on the server, so authorise on your Mac:

   ```sh
   # on the Mac (brew install rclone)
   rclone authorize "drive" "" "" --drive-scope drive.file
   ```

   With `drive.file` rclone sees only files it created itself. Copy the token it prints, then on the server run `rclone config`: new remote named `gdrive`, type `drive`, scope `drive.file`, "Use web browser" = no, paste the token. Put the target in `.env` as `BACKUP_REMOTE=gdrive:personal-os-backups`. Other storage (B2, a Storage Box) works the same way.
   **Or, without any cloud account:** let your Mac pull the encrypted backups. On the server, install `rsync`. On the Mac, create a backup-only key (`ssh-keygen -t ed25519 -N "" -f ~/.ssh/personal-os-backup`) and add its public key to `~/.ssh/authorized_keys` on the server with a read-only restriction:

   ```
   restrict,command="rrsync -ro /var/backups/personal-os" ssh-ed25519 AAAA… mac-backup-pull
   ```

   That key can only read the backup folder, and the backups are encrypted anyway. [scripts/pull-backups.sh](../scripts/pull-backups.sh) does the copying (`POS_SERVER=deploy@<domain>`); run it daily with a launchd agent (`StartCalendarInterval`, plus `RunAtLoad`, so a sleeping Mac catches up when it wakes). Point `POS_BACKUP_DEST` at a Google Drive for desktop folder if you also want the copy in Drive.

3. Create the backup folder once (`sudo mkdir -p /var/backups/personal-os && sudo chown deploy: /var/backups/personal-os`) and run `scripts/backup.sh` by hand. Then schedule it with `crontab -e`:

   ```
   PATH=/usr/local/bin:/usr/bin:/bin
   15 3 * * * cd /opt/personal-os && scripts/backup.sh >> /home/deploy/backup.log 2>&1
   ```

4. Test a restore on the Mac:
   - download a backup file;
   - run `scripts/restore-test.sh <file> <key-file>`;
   - compare the counts it prints with the app.

   Repeat every few months.

## 5. Claude connector (MCP, optional)

To ask Claude about your training from claude.ai and the mobile app, set `POS_PUBLIC_URL=https://<DOMAIN>` in `.env`, run `pos migrate`, rebuild, and add the connector in claude.ai. Steps, revoking access and the tool list: [mcp.md](mcp.md). The Caddyfile needs no change.

## 6. iPhone

Open `https://<DOMAIN>` in Safari, sign in, then Share → Add to Home Screen. The app keeps a full copy on the phone, so it works offline in the gym. Changes sync on launch, every minute, and when the connection returns. Profile → Account shows the sync state.

## Updating

```sh
cd /opt/personal-os && git pull
docker compose --profile server up -d --build
docker compose --profile server run --rm app pos migrate
```

After an update that adds a migration (0003 adds the OAuth tables for the MCP server), `pos migrate` is what creates them.

## Settings the app reads

| Variable | Default | Meaning |
|---|---|---|
| `DATABASE_URL` | set by compose | Postgres connection |
| `POS_TZ` | `Europe/Budapest` | Time zone for imported timestamps that carry none |
| `POS_COOKIE_SECURE` | `1` | Set `0` only for plain-HTTP local testing |
| `POS_PUBLIC_URL` | empty | Public https address; turns on the MCP server at `/mcp` ([mcp.md](mcp.md)) |
| `POS_MCP_EXTRA_REDIRECTS` | empty | Extra OAuth callback origins for testing (not for production) |
| `POS_WEB_DIST` | `web/dist` | Built web app to serve |
