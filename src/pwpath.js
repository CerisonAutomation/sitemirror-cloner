// Re-exported helpers; the actual work happens in pwinit.js.
// Import pwinit.js BEFORE 'playwright' in any module that launches browsers.
import fs from 'node:fs';
import path from 'node:path';
import './pwinit.js';

export function ensurePw() {
  // kept for API compatibility; pwinit.js already ran at import time
  const cache = path.join(process.cwd(), '.cache');
  if (fs.existsSync(path.join(cache, 'playwright'))) {
    process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(cache, 'playwright');
  }
}
