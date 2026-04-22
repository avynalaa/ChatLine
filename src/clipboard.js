import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";

import { imagePart } from "./storage.js";

const execFileAsync = promisify(execFile);

function toPortablePath(relativePath) {
  return relativePath.split(path.sep).join("/");
}

export async function pasteClipboardImage(config, threadId) {
  if (process.platform !== "win32") {
    throw new Error("Clipboard image paste is currently implemented for Windows only. Use /attach on other platforms.");
  }

  const fileName = `${threadId}-${Date.now()}-clipboard.png`;
  const targetPath = path.join(config.assetsDir, fileName);

  const script = [
    "Add-Type -AssemblyName System.Windows.Forms",
    "Add-Type -AssemblyName System.Drawing",
    "if (-not [System.Windows.Forms.Clipboard]::ContainsImage()) {",
    "  Write-Error 'Clipboard does not contain an image.'",
    "  exit 2",
    "}",
    "$image = [System.Windows.Forms.Clipboard]::GetImage()",
    "$image.Save($args[0], [System.Drawing.Imaging.ImageFormat]::Png)"
  ].join("; ");

  try {
    await execFileAsync("powershell.exe", ["-NoProfile", "-STA", "-Command", script, targetPath], {
      windowsHide: true
    });
  } catch (error) {
    const message = error?.stderr?.trim() || error?.message || "Clipboard image capture failed.";
    throw new Error(message);
  }

  return imagePart(toPortablePath(path.relative(config.dataDir, targetPath)), "image/png", "clipboard.png");
}
