# BetterHacker Local Screenshot Service

A Docker container that captures screenshots of top Hacker News stories every 5 minutes and uploads them to Cloudflare R2.

## Setup

### 1. Get R2 Credentials

1. Go to [Cloudflare Dashboard](https://dash.cloudflare.com) → R2
2. Click **Manage R2 API Tokens**
3. Create a new token with **Object Read & Write** permissions
4. Copy your Account ID, Access Key ID, and Secret Access Key

### 2. Configure Environment

```bash
cp .env.example .env
```

Edit `.env` with your credentials:
```
R2_ACCOUNT_ID=your_account_id
R2_ACCESS_KEY_ID=your_access_key_id
R2_SECRET_ACCESS_KEY=your_secret_access_key
R2_BUCKET_NAME=betterhacker-screenshots
```

### 3. Run with Docker

```bash
docker compose up -d --build
```

## Usage

- **View logs**: `docker compose logs -f`
- **Stop**: `docker compose down`
- **Restart**: `docker compose restart`

The service will:
1. Run immediately on startup
2. Run every 5 minutes thereafter
3. Skip screenshots that already exist in R2
