# Openpilot Installer Binary Patcher - Cloudflare Worker

A Cloudflare Worker that intercepts openpilot installer downloads and patches them on-the-fly to use your custom git repository and branch.

## How It Works

1. Your device requests the installer binary from `openpilot.comma.ai`
2. The Worker intercepts the request and fetches the real binary
3. The Worker patches the binary to replace:
   - Git URL: `https://github.com/commaai/openpilot.git` → Your fork
   - Branch: `release3` → Your branch
4. The Worker returns the patched binary
5. Your device installs from your custom fork/branch

## Setup

### Prerequisites

- A Cloudflare account (free tier is sufficient)
- [Wrangler CLI](https://developers.cloudflare.com/workers/wrangler/install-and-update/) installed

```bash
npm install -g wrangler
```

### Step 1: Configure Your Settings

Edit `worker.js` and update the `CONFIG` section:

```javascript
const CONFIG = {
  GIT_URL: 'https://github.com/yourname/openpilot.git',  // Your fork
  BRANCH: 'your-branch',                                  // Your branch
  TARGET_HOST: 'openpilot.comma.ai',                      // Don't change
  URL_PREFIX: 'https://github.com/commaai/openpilot.git?', // Don't change
};
```

### Step 2: Deploy to Cloudflare

```bash
# Login to Cloudflare
wrangler login

# Deploy the worker
wrangler deploy
```

After deployment, you'll get a URL like:
```
https://openpilot-installer-patcher.your-subdomain.workers.dev
```

### Step 3: Use the Worker

On your device, input the installer download URL to use your worker:

**Original:**
```
https://openpilot.comma.ai
```

**Modified:**
```
https://install.pico-flexray.xyz
```

## Advanced Configuration

### Using Environment Variables

Instead of hardcoding values in `worker.js`, you can use environment variables:

1. Edit `wrangler.toml`:
   ```toml
   [vars]
   GIT_URL = "https://github.com/yourname/openpilot.git"
   BRANCH = "your-branch"
   ```

2. Update `worker.js` to read from `env`:
   ```javascript
   const CONFIG = {
     GIT_URL: env.GIT_URL || 'https://github.com/yourname/openpilot.git',
     BRANCH: env.BRANCH || 'your-branch',
     // ...
   };
   ```

### Using Secrets (for Private Repos)

If you need to add authentication:

```bash
# Set a secret (e.g., GitHub token)
wrangler secret put GITHUB_TOKEN

# Use in worker.js
const token = env.GITHUB_TOKEN;
```

### Custom Domain Setup

1. In Cloudflare Dashboard:
   - Go to Workers & Pages
   - Select your worker
   - Click "Add Custom Domain"
   - Enter: `installer.yourdomain.com`

2. Update your device's installer URL to use the custom domain

## Testing

### Test with curl

```bash
# Download through your worker
curl -L https://openpilot-installer-patcher.your-subdomain.workers.dev/installer \
  -o installer_patched

# Verify the patch (Linux/macOS)
strings installer_patched | grep "https://github.com"
strings installer_patched | grep "your-branch"
```

### View Logs

```bash
# Real-time logs
wrangler tail

# Or in Cloudflare Dashboard
# Workers & Pages > Your Worker > Logs
```

## Troubleshooting

### Worker Not Patching Binary

Check the logs for:
- "Binary does not contain magic string" → Original binary format changed
- "Failed to patch binary" → URL/branch too long for allocated space

### Binary Too Large

Cloudflare Workers have size limits:
- Free tier: 1MB request/response
- Paid tier: 100MB with Streams

If installer is too large, you may need:
1. Paid plan with Workers Unbound
2. Or use the Python proxy version instead

### Wrong Binary Returned

Ensure your `TARGET_HOST` and `URL_PREFIX` match the actual binary structure:

```bash
# Check what's in the original binary
strings original_installer | grep "github.com"
```

# Install wrangler locally
npm install -D wrangler

# Add scripts to package.json
npm pkg set scripts.deploy="wrangler deploy"
npm pkg set scripts.dev="wrangler dev"
npm pkg set scripts.tail="wrangler tail"

# Deploy
npm run deploy
```

## License

Same as openpilot project.

## Support

For issues specific to this worker, check:
1. Cloudflare Workers docs: https://developers.cloudflare.com/workers/
2. Wrangler docs: https://developers.cloudflare.com/workers/wrangler/
3. Original openpilot repo for installer binary format changes
