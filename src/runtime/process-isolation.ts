import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

export interface ProcessIsolationCapabilities {
  platform: NodeJS.Platform;
  osSandboxAvailable: boolean;
  /** True only when an active OS-level filesystem/network sandbox wrapper is enforced for child processes. */
  enforced: boolean;
  mechanism: 'bubblewrap' | 'sandbox-exec' | 'appcontainer' | 'none';
  details: string;
}

let cachedProbe: ProcessIsolationCapabilities | null = null;

function commandExists(cmd: string): boolean {
  try {
    const checker = process.platform === 'win32' ? 'where' : 'which';
    const res = spawnSync(checker, [cmd], {
      stdio: 'ignore',
      timeout: 1500,
      windowsHide: true,
    });
    return res.status === 0;
  } catch {
    return false;
  }
}

export function probeProcessIsolationCapabilities(forceRefresh = false): ProcessIsolationCapabilities {
  if (cachedProbe && !forceRefresh) {
    return cachedProbe;
  }

  const platform = process.platform;
  if (platform === 'linux') {
    const hasBwrap = commandExists('bwrap');
    const hasLandlock = fs.existsSync('/sys/kernel/security/lsm')
      ? fs.readFileSync('/sys/kernel/security/lsm', 'utf8').includes('landlock')
      : false;
    cachedProbe = {
      platform,
      osSandboxAvailable: hasBwrap,
      enforced: false,
      mechanism: hasBwrap ? 'bubblewrap' : 'none',
      details: hasBwrap
        ? `bubblewrap detected (landlock=${hasLandlock}); unattended untrusted external processes remain blocked until explicit OS sandbox enforcement is enabled.`
        : `No OS sandbox wrapper active on Linux (bwrap=false, landlock=${hasLandlock}); command filtering and git worktrees do not substitute for OS isolation.`,
    };
    return cachedProbe;
  }

  if (platform === 'darwin') {
    const hasSandboxExec = fs.existsSync('/usr/bin/sandbox-exec');
    cachedProbe = {
      platform,
      osSandboxAvailable: hasSandboxExec,
      enforced: false,
      mechanism: hasSandboxExec ? 'sandbox-exec' : 'none',
      details:
        'macOS sandbox-exec presence detected; OS sandbox enforcement is not active for unattended external processes.',
    };
    return cachedProbe;
  }

  cachedProbe = {
    platform,
    osSandboxAvailable: false,
    enforced: false,
    mechanism: 'none',
    details:
      'OS-level filesystem/network isolation is not active on this platform; unattended external execution of untrusted commands is denied.',
  };
  return cachedProbe;
}
