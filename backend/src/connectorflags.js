// Connectors an administrator turned off for everyone (Admin → Connectors), stored as one platform setting.
import { platformSetting } from './admin.js';

export async function disabledConnectors() {
  try { const v = JSON.parse(await platformSetting('connectors.disabled', '[]')); return new Set(Array.isArray(v) ? v.map(String) : []); } catch { return new Set(); }
}
