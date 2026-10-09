// Impede o Windows de entrar em espera/suspensão enquanto há obras sendo guardadas no Drive.
// Abre um PowerShell escondido que pede ao sistema "continue acordado" e fica parado; quando o último
// envio acaba, ele é encerrado e o PC volta a se comportar normalmente. Em outros sistemas não faz nada.
// (A tela pode apagar normalmente: só a suspensão do computador é impedida.)

import { spawn } from "node:child_process";

const SCRIPT = `
Add-Type -Namespace W -Name K -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);'
[void][W.K]::SetThreadExecutionState(0x80000001)  # ES_CONTINUOUS | ES_SYSTEM_REQUIRED
while ($true) { Start-Sleep -Seconds 30 }
`;

let proc = null;
const usuarios = new Set();

export function manterAcordado(quem) {
  usuarios.add(quem);
  if (proc || process.platform !== "win32") return;
  try {
    proc = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", SCRIPT], { stdio: "ignore", windowsHide: true });
    proc.on("exit", () => { proc = null; });
    proc.on("error", () => { proc = null; });
    proc.unref();
    console.error("[acordado] PC impedido de suspender enquanto guarda no Drive");
  } catch (e) { console.error("[acordado]", e.message); }
}

export function liberar(quem) {
  usuarios.delete(quem);
  if (usuarios.size || !proc) return;
  try { proc.kill(); } catch { /* já saiu */ }
  proc = null;
  console.error("[acordado] liberado: o PC pode suspender de novo");
}

process.on("exit", () => { try { proc?.kill(); } catch { /* ignore */ } });
