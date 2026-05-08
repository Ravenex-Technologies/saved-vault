# Installation Guide

Saved Vault has two install methods. Pick the one that matches your setup.

## Method 1: Docker (recommended)

This is the easiest way. Everything runs in containers — no Node.js install needed.

### Prerequisites

- Docker and Docker Compose. On Mac/Windows, install [Docker Desktop](https://www.docker.com/products/docker-desktop). On Linux, install `docker` and `docker-compose-plugin` via your package manager.

### Steps

```bash
# 1. Clone the repo
git clone https://github.com/YOUR_USERNAME/saved-vault.git
cd saved-vault

# 2. Start it
docker compose up

# 3. Open http://localhost:5173
```

That's it. The first `docker compose up` will take 1-2 minutes to build the images. Subsequent starts are instant.

### Stopping it

Press `Ctrl+C` in the terminal, or in another terminal:

```bash
docker compose down
```

### Updating to a new version

```bash
git pull
docker compose build
docker compose up
```

### Where is my cache?

The thumbnail cache lives in `./cache/thumb-cache.json` in the project directory. This persists between restarts. Delete the file to force a fresh fetch.

## Method 2: Manual install (Node.js)

Use this if you don't have Docker or want to run from source for development.

### Prerequisites

- Node.js 18 or newer ([download](https://nodejs.org))
- npm (comes with Node.js)

### Steps

```bash
# 1. Clone the repo
git clone https://github.com/YOUR_USERNAME/saved-vault.git
cd saved-vault

# 2. Install dependencies
npm install

# 3. Start both services with one command
npm start

# Or run them in separate terminals:
node proxy.js          # terminal 1
npm run dev            # terminal 2

# 4. Open http://localhost:5173
```

### Stopping it

Press `Ctrl+C` in each terminal.

## Getting your Instagram data

Saved Vault needs your `saved_posts.json` file from Instagram.

### How to request it

1. Open Instagram (app or web)
2. **Settings and activity** → **Accounts Center**
3. **Your information and permissions** → **Download your information**
4. **Download or transfer information** → pick your account
5. Choose **Some of your information**
6. Scroll to the **Your Instagram activity** section, select **Saved**
7. Tap **Next** → **Download to device**
8. Set:
   - **Date range**: All time
   - **Format**: JSON
9. Tap **Create files**

Instagram emails you a download link. Timing varies:
- Small accounts: a few hours
- Large accounts (10K+ saves): up to 48 hours

The link is valid for **4 days** — don't ignore the email.

### Where is the file in the export?

The download is a `.zip`. Inside, navigate to:

```
your_instagram_activity/saved/saved_posts.json
```

That's the file you upload to Saved Vault.

## Troubleshooting

### "Port already in use"

Something else is using port 5173 or 3001. Either stop that service or edit `docker-compose.yml` to use different ports:

```yaml
ports:
  - "5174:5173"  # change the left side
```

### Thumbnails aren't loading

Check the proxy is running:

```bash
curl http://localhost:3001/status
```

If you see a JSON response, the proxy is healthy. If not, restart it.

If the proxy is healthy but thumbnails still fail, Instagram may have changed their HTML. Check the project's GitHub Issues to see if it's a known problem.

### Import fails on a large file

The browser parses your JSON in-memory. If the file is over 200MB, you might hit memory limits. You can manually split the file or ask in Issues for help.

### "Cannot find module 'express'"

Run `npm install` first. If it still fails:

```bash
rm -rf node_modules package-lock.json
npm install
```

## Next steps

- See [FAQ.md](FAQ.md) for common questions
- See the main [README.md](../README.md) for feature overview
- File issues at https://github.com/YOUR_USERNAME/saved-vault/issues
