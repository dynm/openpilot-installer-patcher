/**
 * Cloudflare Worker: Openpilot Installer Binary Patcher
 *
 * Intercepts requests to openpilot.comma.ai, patches the installer binary
 * to use your custom git URL and branch.
 *
 * Usage:
 *   1. Deploy this worker to Cloudflare
 *   2. Point your device to: https://your-worker.workers.dev (no path needed)
 *   3. The worker will automatically patch the installer binary from openpilot.comma.ai
 */

// ============================================================================
// Configuration - Update these values
// ============================================================================

const CONFIG = {
  // Your custom git repository URL
  GIT_URL: 'https://github.com/dynm/sunnypilot.git',

  // Your custom branch name
  BRANCH: 'pico-flexray',

  // Target host to proxy (usually don't need to change this)
  TARGET_HOST: 'openpilot.comma.ai',

  // URL prefix to search for in binary (default openpilot URL)
  URL_PREFIX: 'https://github.com/commaai/openpilot.git?',
};

// ============================================================================
// Binary Patching Logic
// ============================================================================

/**
 * Find a null-terminated C string field containing the given position
 */
function findCStringField(buffer, position) {
  if (position < 0 || position >= buffer.length) {
    throw new Error('Position out of range');
  }

  // Find start (last null before position, or 0)
  let start = position;
  while (start > 0 && buffer[start - 1] !== 0) {
    start--;
  }

  // Find end (next null after position)
  let end = position;
  while (end < buffer.length && buffer[end] !== 0) {
    end++;
  }

  if (end >= buffer.length) {
    throw new Error('Unterminated C string (missing null)');
  }

  // Include the terminating null
  return { start, end: end + 1 };
}

/**
 * Locate the URL field in the binary
 */
function locateUrlField(buffer, urlPrefix) {
  const prefixBytes = new TextEncoder().encode(urlPrefix);

  // Simple byte-by-byte search
  let pos = -1;
  for (let i = 0; i <= buffer.length - prefixBytes.length; i++) {
    let match = true;
    for (let j = 0; j < prefixBytes.length; j++) {
      if (buffer[i + j] !== prefixBytes[j]) {
        match = false;
        break;
      }
    }
    if (match) {
      pos = i;
      break;
    }
  }

  if (pos === -1) {
    throw new Error(`URL prefix not found in binary: ${urlPrefix}`);
  }

  return findCStringField(buffer, pos);
}

/**
 * Locate the branch field (should be shortly after URL field)
 */
function locateBranchField(buffer, afterOffset) {
  // Look for pattern: '?' followed by spaces (at least 3) and then '\0'
  // We search within a reasonable range after the URL field (e.g., next 500 bytes)
  const searchRange = Math.min(afterOffset + 500, buffer.length);

  for (let i = afterOffset; i < searchRange - 5; i++) {
    // Look for '?' (0x3f)
    if (buffer[i] === 63) {
      // Check if followed by spaces
      let spaceCount = 0;
      let j = i + 1;
      while (j < buffer.length && buffer[j] === 32) {
        spaceCount++;
        j++;
      }

      // If we have at least 3 spaces followed by null, this might be our field
      if (spaceCount >= 3 && j < buffer.length && buffer[j] === 0) {
        // Verify this looks like a reasonable branch field by checking the bytes before '?'
        // They should be printable ASCII (branch name)
        const startCheck = Math.max(0, i - 30);
        let looksValid = true;

        for (let k = startCheck; k < i; k++) {
          const byte = buffer[k];
          // Should be printable ASCII or null (which marks the previous field's end)
          if (byte === 0) {
            // Found the start of this field
            break;
          }
          if (byte < 32 || byte > 126) {
            looksValid = false;
            break;
          }
        }

        if (looksValid) {
          return findCStringField(buffer, i);
        }
      }
    }
  }

  throw new Error('Could not locate branch field near URL field');
}

/**
 * Encode a value into a fixed-size field (space-padded, null-terminated)
 */
function encodeIntoFixedField(value, fieldSize) {
  if (fieldSize < 2) {
    throw new Error('Field size too small');
  }

  // Ensure value ends with '?'
  if (!value.endsWith('?')) {
    value = value + '?';
  }

  const bytes = new TextEncoder().encode(value);

  if (bytes.length > fieldSize - 1) {
    throw new Error(
      `New value too long for field: ${bytes.length} > ${fieldSize - 1}. ` +
      `Choose a shorter URL/branch.`
    );
  }

  // Create padded array: value + spaces + null
  const padded = new Uint8Array(fieldSize);
  padded.set(bytes, 0);

  // Fill with spaces
  for (let i = bytes.length; i < fieldSize - 1; i++) {
    padded[i] = 32; // space
  }

  // Null terminator
  padded[fieldSize - 1] = 0;

  return padded;
}

/**
 * Extract visible string from field (for logging)
 */
function extractVisibleString(buffer, field) {
  const bytes = buffer.slice(field.start, field.end - 1); // exclude null
  return new TextDecoder().decode(bytes);
}

/**
 * Main patch function
 */
function patchBinary(arrayBuffer, gitUrl, branch, urlPrefix) {
  const buffer = new Uint8Array(arrayBuffer);

  // Locate fields
  const urlField = locateUrlField(buffer, urlPrefix);
  const branchField = locateBranchField(buffer, urlField.end);

  // Extract old values for logging
  const oldUrl = extractVisibleString(buffer, urlField);
  const oldBranch = extractVisibleString(buffer, branchField);

  // Create output buffer (copy of input)
  const output = new Uint8Array(buffer);

  // Encode and patch new values
  const urlFieldSize = urlField.end - urlField.start;
  const branchFieldSize = branchField.end - branchField.start;

  const newUrlBytes = encodeIntoFixedField(gitUrl, urlFieldSize);
  const newBranchBytes = encodeIntoFixedField(branch, branchFieldSize);

  output.set(newUrlBytes, urlField.start);
  output.set(newBranchBytes, branchField.start);

  // Extract new values for logging
  const newUrl = extractVisibleString(output, urlField);
  const newBranch = extractVisibleString(output, branchField);

  return {
    buffer: output.buffer,
    info: {
      url: {
        offset: `0x${urlField.start.toString(16)}`,
        size: urlFieldSize,
        old: oldUrl,
        new: newUrl,
      },
      branch: {
        offset: `0x${branchField.start.toString(16)}`,
        size: branchFieldSize,
        old: oldBranch,
        new: newBranch,
      },
    },
  };
}

// ============================================================================
// Cloudflare Worker Request Handler
// ============================================================================

/**
 * Headers that should NOT be forwarded to upstream
 */
const SKIP_REQUEST_HEADERS = new Set([
  'cf-connecting-ip',
  'cf-ipcountry',
  'cf-ray',
  'cf-visitor',
  'x-forwarded-proto',
  'x-forwarded-for',
  'x-real-ip',
]);

/**
 * Headers that should NOT be returned to client from upstream
 */
const SKIP_RESPONSE_HEADERS = new Set([
  'content-encoding',
  'transfer-encoding',
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'upgrade',
]);

/**
 * Copy headers from source to target, excluding specified headers
 */
function copyHeaders(source, skipSet) {
  const headers = new Headers();
  for (const [key, value] of source.entries()) {
    if (!skipSet.has(key.toLowerCase())) {
      headers.set(key, value);
    }
  }
  return headers;
}

/**
 * Check if response body should be patched
 */
function shouldPatchResponse(contentType, bodySize) {
  // Check content type for binary formats
  const ct = (contentType || '').toLowerCase();
  if (ct.includes('octet-stream') ||
      ct.includes('application/x-executable') ||
      ct.includes('binary')) {
    return true;
  }

  // If no clear content type, check size (installers are typically large)
  if (!ct && bodySize > 100_000) { // > 100KB without content-type
    return true;
  }

  return false;
}

/**
 * Check if binary contains the magic URL prefix
 */
function containsMagicString(buffer) {
  const prefixBytes = new TextEncoder().encode(CONFIG.URL_PREFIX);

  for (let i = 0; i <= buffer.length - prefixBytes.length; i++) {
    let match = true;
    for (let j = 0; j < prefixBytes.length; j++) {
      if (buffer[i + j] !== prefixBytes[j]) {
        match = false;
        break;
      }
    }
    if (match) {
      return true;
    }
  }

  return false;
}

/**
 * Main request handler
 */
async function handleRequest(request) {
  const requestUrl = new URL(request.url);

  // Require device headers (openpilot installer requests these)
  // If missing, behave like the origin doesn't exist.
  const serial = request.headers.get('X-openpilot-serial');
  const deviceType = request.headers.get('X-openpilot-device-type');
  if (!serial || !serial.trim() || !deviceType || !deviceType.trim()) {
    return new Response('Not Found', { status: 404 });
  }

  // Build target URL - forward path and query to openpilot.comma.ai
  const targetUrl = new URL(
    requestUrl.pathname + requestUrl.search,
    `https://${CONFIG.TARGET_HOST}`
  );

  console.log(`[${request.method}] ${targetUrl.href}`);

  // Copy relevant headers (including User-Agent, Accept, etc.)
  const upstreamHeaders = copyHeaders(request.headers, SKIP_REQUEST_HEADERS);

  // Ensure Host header is set correctly
  upstreamHeaders.set('Host', CONFIG.TARGET_HOST);

  // Create upstream request
  const upstreamRequest = new Request(targetUrl.href, {
    method: request.method,
    headers: upstreamHeaders,
    body: request.method !== 'GET' && request.method !== 'HEAD' ? request.body : null,
    redirect: 'follow',
  });

  // Fetch from upstream
  let response;
  try {
    response = await fetch(upstreamRequest);
  } catch (error) {
    console.error(`[ERROR] Upstream fetch failed: ${error.message}`);
    return new Response(`Proxy error: ${error.message}`, {
      status: 502,
      statusText: 'Bad Gateway',
    });
  }

  console.log(`[${response.status}] ${response.headers.get('Content-Type') || 'no content-type'} (${response.headers.get('Content-Length') || 'unknown'} bytes)`);

  // Check if we should even try to patch this response
  const contentType = response.headers.get('Content-Type');
  const contentLength = parseInt(response.headers.get('Content-Length') || '0');

  if (!shouldPatchResponse(contentType, contentLength)) {
    // Pass through unmodified (HTML, JSON, small files, etc.)
    console.log('[PASSTHROUGH] Not a binary file, passing through');
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  }

  // Read response body for patching
  const arrayBuffer = await response.arrayBuffer();
  const buffer = new Uint8Array(arrayBuffer);

  // Check if binary contains our magic string
  if (!containsMagicString(buffer)) {
    console.log('[PASSTHROUGH] Binary does not contain magic URL prefix');
    return new Response(arrayBuffer, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  }

  // Patch the binary
  console.log('[PATCHING] Binary contains magic string, patching...');

  let patchedBuffer;
  let patchInfo;

  try {
    const result = patchBinary(
      arrayBuffer,
      CONFIG.GIT_URL,
      CONFIG.BRANCH,
      CONFIG.URL_PREFIX
    );
    patchedBuffer = result.buffer;
    patchInfo = result.info;

    console.log(`  [URL] ${patchInfo.url.old.trim()} -> ${patchInfo.url.new.trim()}`);
    console.log(`  [BRANCH] ${patchInfo.branch.old.trim()} -> ${patchInfo.branch.new.trim()}`);
  } catch (error) {
    console.error(`[ERROR] Failed to patch binary: ${error.message}`);
    // Return unpatched on error
    return new Response(arrayBuffer, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  }

  // Create response headers, excluding problematic ones
  const responseHeaders = copyHeaders(response.headers, SKIP_RESPONSE_HEADERS);

  // Update Content-Length to match patched binary
  responseHeaders.set('Content-Length', patchedBuffer.byteLength.toString());

  // Add custom header to indicate patching
  responseHeaders.set('X-Openpilot-Patched', 'true');

  console.log('[SUCCESS] Binary patched and returned');

  return new Response(patchedBuffer, {
    status: response.status,
    statusText: response.statusText,
    headers: responseHeaders,
  });
}

// ============================================================================
// Worker Entry Point
// ============================================================================

export default {
  async fetch(request, _env, _ctx) {
    try {
      return await handleRequest(request);
    } catch (error) {
      console.error(`Worker error: ${error}`);
      return new Response(`Worker error: ${error.message}`, {
        status: 500,
        statusText: 'Internal Server Error',
      });
    }
  },
};
