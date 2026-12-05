import { spawn } from "node:child_process";

// Opens the default browser without a shell, so `&` in an OAuth URL is not treated as a command separator.
export function openUrl(url: string, platform: NodeJS.Platform = process.platform): void {
  const [command, args] =
    platform === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler", url]] : platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
  const child = spawn(command, args, { stdio: "ignore", detached: true });
  // A missing opener is not fatal: the URL is also printed for the user to open by hand.
  child.on("error", () => undefined);
  child.unref();
}
