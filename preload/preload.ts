/**
 * EverFern Desktop — Preload Script
 *
 * Exposes a secure, typed API to the renderer process via contextBridge.
 * All IPC calls go through this bridge — the renderer never touches
 * Electron internals directly.
 */

import { contextBridge, ipcRenderer } from 'electron';
import type { SubAgentProgressEvent } from '../src/app/chat/types';

ipcRenderer.setMaxListeners(200);

// Export through the Electron bridge release while its encryption keys still work.
if (typeof window !== 'undefined' && process.versions.electron && !process.env.EVERFERN_SHELL) {
  window.addEventListener('DOMContentLoaded', () => {
    const snapshot = () => {
      try {
        const storage: Record<string, string> = {};
        for (let i = 0; i < localStorage.length; i++) {
          const key = localStorage.key(i);
          if (key) storage[key] = localStorage.getItem(key) || '';
        }
        void ipcRenderer.invoke('system:export-tauri-migration', storage).catch(() => {});
      } catch { /* Storage may be unavailable while navigating. */ }
    };
    snapshot();
    window.addEventListener('beforeunload', snapshot);
    window.setInterval(snapshot, 60_000);
  }, { once: true });
}

const sentLocalExecutionResponses = new Set<string>();
const listenersMap = new Map<any, any>();

// ── Type Definitions for Providers ────────────────────────────────

export type ProviderType = 'openai' | 'anthropic' | 'deepseek' | 'minimax' | 'ollama' | 'ollama-cloud' | 'lmstudio' | 'llamacpp' | 'everfern' | 'gemini' | 'nvidia' | 'openrouter';

// ── Type Definitions for Local Execution ──────────────────────────

export interface LocalExecutionRequest {
  type: 'local_execution_request';
  requestId: string;
  command: string;
  shellType: string;
  reason: string;
  conversationId: string;
  /** Navis and Computer Use: let the user pick this PC or the EverFern VM. */
  machineChoice?: boolean;
  defaultTarget?: 'host' | 'vm';
}

export interface LocalExecutionResponse {
  requestId: string;
  approved: boolean;
  alwaysAllow: boolean;
  allowPrefix?: boolean;
  /** Where the approved task runs, when the request offered a machine choice. */
  target?: 'host' | 'vm';
}

export interface ProviderMeta {
  type: ProviderType;
  name: string;
  description: string;
  image: string;
  requiresApiKey: boolean;
  isLocal: boolean;
  defaultModel: string;
  engine: 'local' | 'online' | 'everfern';
  baseUrl?: string;
  enabled?: boolean;  // Whether the provider is configured and available
}

export interface FlatModelEntry {
  id: string;           // model ID passed to API calls
  name: string;         // human-readable display name
  provider: string;     // display name of provider
  providerType: ProviderType;
  size?: number;
  parameterSize?: string;
}

// Re-export event types for frontend use
export type { SubAgentProgressEvent } from '../src/app/chat/types';
export type { DebateStreamEvent, DebateDisplayData } from '../src/app/chat/types/debate-types';

// The EverFern Cloud sign-in, decrypted by the main process. Loaded once, synchronously,
// so pages that read it on their first render see it. Changes are written back encrypted.
const secureSessionValues: Record<string, string> = (() => {
  try { return ipcRenderer.sendSync('secure-session:load') || {}; } catch { return {}; }
})();

contextBridge.exposeInMainWorld('electronAPI', {
  secureSession: {
    getItem: (key: string): string | null => secureSessionValues[key] ?? null,
    setItem: (key: string, value: string) => { secureSessionValues[key] = String(value); return ipcRenderer.invoke('secure-session:set', key, String(value)); },
    removeItem: (key: string) => { delete secureSessionValues[key]; return ipcRenderer.invoke('secure-session:set', key, null); },
  },
  // ── Window Controls ────────────────────────────────────────────
  window: {
    minimize:    () => ipcRenderer.invoke('window:minimize'),
    maximize:    () => ipcRenderer.invoke('window:maximize'),
    close:       () => ipcRenderer.invoke('window:close'),
    isMaximized: () => ipcRenderer.invoke('window:is-maximized'),
  },

  // ── System ───────────────────────────────────────────────────────
  system: {
    getUsername:    () => ipcRenderer.invoke('system:get-username'),
    getPlatform:    () => ipcRenderer.invoke('system:get-platform'),
    openFilePicker: (options?: any) => ipcRenderer.invoke('system:open-file-picker', options),
    openFolderPicker: () => ipcRenderer.invoke('system:open-folder-picker'),
    ocrStatus: () => ipcRenderer.invoke('system:ocr-status'),
    ocrInstall: () => ipcRenderer.invoke('system:ocr-install'),
    onOcrProgress: (cb: (data: { percent: number; step: string; detail: string }) => void) => {
      const handler = (_e: any, data: any) => cb(data);
      ipcRenderer.on('system:ocr-progress', handler);
      return () => { ipcRenderer.removeListener('system:ocr-progress', handler); };
    },
    ocrPdf: (params: { pdfPath: string; engine?: string; backend?: string; installIfMissing?: boolean }) => ipcRenderer.invoke('system:ocr-pdf', params),
    pdfPages: (params: { pdfPath: string; maxPages?: number; installIfMissing?: boolean }) => ipcRenderer.invoke('system:pdf-pages', params),
    wipeAccount:    (confirmPhrase?: string) => ipcRenderer.invoke('system:wipe-account', confirmPhrase),
    getPermissionStatus: () => ipcRenderer.invoke('permissions:status'),
    grantPermission:     () => ipcRenderer.invoke('permissions:grant'),
    onPermissionRequest: (cb: () => void) => {
      ipcRenderer.on('system:request-permission', () => cb());
    },
    ollamaStatus:  () => ipcRenderer.invoke('system:ollama-status'),
    ollamaInstall: () => ipcRenderer.invoke('system:ollama-install'),
    ollamaPull:    (modelName: string) => ipcRenderer.invoke('system:ollama-pull', modelName),
    pullLocalModelTerminal: (params: { provider?: 'ollama' | 'lmstudio'; modelTag: string }) => ipcRenderer.invoke('system:pull-local-model-terminal', params),
    transcribeLocal: (audioBuffer: ArrayBuffer) => ipcRenderer.invoke('system:transcribe-local', audioBuffer),
    transcribeAudio: (audioBuffer: ArrayBuffer, userApiKey?: string) => ipcRenderer.invoke('system:transcribe-audio', audioBuffer, userApiKey),
    openTerminalInstaller: (action: 'install-all' | 'pull-model') => ipcRenderer.invoke('system:open-terminal-installer', action),
    onOllamaInstallLine: (cb: (data: { line: string, type: 'stdout'|'stderr' }) => void) => {
      ipcRenderer.on('system:ollama-install-line', (_e, data) => cb(data));
      ipcRenderer.on('system:ollama-pull-line', (_e, data) => cb(data));
    },
    removeOllamaListeners: () => {
      ipcRenderer.removeAllListeners('system:ollama-install-line');
      ipcRenderer.removeAllListeners('system:ollama-pull-line');
    },
    openExternal: (url: string) => ipcRenderer.invoke('system:open-external', url),
    fetchMetadata: (url: string) => ipcRenderer.invoke('system:fetch-metadata', url),
    checkWSL:       () => ipcRenderer.invoke('system:checkWSL'),
    getWSLInfo:     () => ipcRenderer.invoke('system:getWSLInfo'),
    startVMDesktop: (opts?: { openUrl?: string; app?: string }) => ipcRenderer.invoke('system:startVMDesktop', opts),
    openVMBrowser:  (url: string, app?: string) => ipcRenderer.invoke('system:openVMBrowser', url, app),
    stopVMDesktop:  () => ipcRenderer.invoke('system:stopVMDesktop'),
    prewarmVM:      (workerId?: string) => ipcRenderer.invoke('system:prewarmVM', workerId),
    checkDocker:    () => ipcRenderer.invoke('system:checkDocker'),
    installWSL:     () => ipcRenderer.invoke('system:installWSL'),
    setupDockerUbuntu: () => ipcRenderer.invoke('system:setupDockerUbuntu'),
    checkEnvironmentDependencies: () => ipcRenderer.invoke('system:checkEnvironmentDependencies'),
    setupEnvironmentDependencies: () => ipcRenderer.invoke('system:setupEnvironmentDependencies'),
    onVMSetupLog: (cb: (data: { timestamp: string; message: string; level?: 'info' | 'success' | 'warn' | 'error'; step?: number }) => void) => {
      ipcRenderer.on('system:vm-setup-log', (_e, data) => cb(data));
    },
    removeVMSetupLogListeners: () => {
      ipcRenderer.removeAllListeners('system:vm-setup-log');
    },
    toHostPath:     (pathStr: string) => ipcRenderer.invoke('system:to-host-path', pathStr),
    getVersion:     () => ipcRenderer.invoke('system:get-version'),
    detectHardware: () => ipcRenderer.invoke('system:detect-hardware'),
    getModelRequirements: (params?: { vramGB?: number; ramGB?: number; isAppleSilicon?: boolean; gpuName?: string; search?: string; modelId?: string }) => ipcRenderer.invoke('system:get-model-requirements', params),
    getLocalModels: (params?: { provider?: string; baseUrl?: string }) => ipcRenderer.invoke('system:get-local-models', params),
    checkForUpdates: () => ipcRenderer.invoke('system:check-for-updates'),
    onUpdateAvailable: (cb: (info: any) => void) => ipcRenderer.on('update-available', (_e, info) => cb(info)),
    onUpdateDownloaded: (cb: (info: any) => void) => ipcRenderer.on('update-downloaded', (_e, info) => cb(info)),
    onUpdateProgress: (cb: (progress: any) => void) => ipcRenderer.on('download-progress', (_e, progress) => cb(progress)),
    onUpdateError: (cb: (error: string) => void) => ipcRenderer.on('update-error', (_e, error) => cb(error)),
    restartAndUpdate: () => ipcRenderer.invoke('restart-and-update'),
    getUpdateStatus: () => ipcRenderer.invoke('system:get-update-status'),
    startDispatch:  (config: { sessionId: string, pinCode: string, url: string, apiUrl: string, key: string, token: string, userId: string, isForever?: boolean }) => ipcRenderer.invoke('system:start-dispatch', config),
    restoreDispatch: (config: { url: string, apiUrl: string, key: string, token: string, userId: string }) => ipcRenderer.invoke('system:restore-dispatch', config),
    stopDispatch:   () => ipcRenderer.invoke('system:stop-dispatch'),
    onDispatchActive: (cb: () => void) => {
      ipcRenderer.on('system:dispatch-active', () => cb());
    },
    onDispatchCommand: (cb: (command: string, model?: string) => void) => {
      ipcRenderer.on('system:dispatch-command', (_evt, data: { command: string; model?: string }) => cb(data.command, data.model));
    },
    broadcastDispatch: (event: string, data: any) => ipcRenderer.invoke('system:broadcast-dispatch', { event, data }),
    ensureAttachmentInVm: (filePath: string) => ipcRenderer.invoke('system:ensure-attachment-in-vm', filePath),
    openFile: (filePath: string, appPath?: string) => ipcRenderer.invoke('system:open-file', filePath, appPath),
    getFileApps: (filePath: string) => ipcRenderer.invoke('system:get-file-apps', filePath),
    readImageDataUrl: (filePath: string) => ipcRenderer.invoke('system:read-image-data-url', filePath),
    parsePptx: (filePath: string) => ipcRenderer.invoke('system:parse-pptx', filePath),
    parseDocx: (filePath: string) => ipcRenderer.invoke('system:parse-docx', filePath),
    parseXlsx: (filePath: string) => ipcRenderer.invoke('system:parse-xlsx', filePath),
  },

  // ── System Tray ──────────────────────────────────────────────────
  tray: {
    showWindow:   () => ipcRenderer.invoke('tray:show-window'),
    hideToTray:   () => ipcRenderer.invoke('tray:hide-to-tray'),
    isSupported:  () => ipcRenderer.invoke('tray:is-supported'),
    updateMenu:   () => ipcRenderer.invoke('tray:update-menu'),
    onOpenSettings: (cb: () => void) => {
      ipcRenderer.on('tray:open-settings', () => cb());
    },
    removeListeners: () => {
      ipcRenderer.removeAllListeners('tray:open-settings');
    }
  },

  // ── Auto-Start ────────────────────────────────────────────────────
  autoStart: {
    getStatus:        () => ipcRenderer.invoke('autostart:get-status'),
    enable:           () => ipcRenderer.invoke('autostart:enable'),
    disable:          () => ipcRenderer.invoke('autostart:disable'),
    getInfo:          () => ipcRenderer.invoke('autostart:get-info'),
    validateSupport:  () => ipcRenderer.invoke('autostart:validate-support'),
  },

  // ── Config Store ───────────────────────────────────────────────
  saveConfig: (config: any) => ipcRenderer.invoke('save-config', config),
  loadConfig: ()            => ipcRenderer.invoke('load-config'),

  // ── Voice Overlay ────────────────────────────────────────────────
  voiceOverlay: {
    onStateChange: (cb: (data: any) => void) => {
      ipcRenderer.on('voice-overlay:state', (_e, data) => cb(data));
    },
    removeListeners: () => {
      ipcRenderer.removeAllListeners('voice-overlay:state');
      ipcRenderer.removeAllListeners('voice-overlay:audio-levels');
      ipcRenderer.removeAllListeners('voice-overlay:answer-submitted');
    },
    sendAudioLevels: (levels: number[]) => {
      ipcRenderer.send('voice-overlay:audio-levels', levels);
    },
    onAudioLevels: (cb: (levels: number[]) => void) => {
      ipcRenderer.on('voice-overlay:audio-levels', (_e, levels) => cb(levels));
    },
    sendState: (state: any) => {
      ipcRenderer.send('voice-overlay:set-state', state);
    },
    submitAnswer: (answers: any) => {
      ipcRenderer.send('voice-overlay:submit-answer', answers);
    },
    onSubmitAnswer: (cb: (answers: any) => void) => {
      ipcRenderer.on('voice-overlay:answer-submitted', (_e, answers) => cb(answers));
    }
  },

  // ── Workers (store + each worker's VM workspace) ───────────────
  workers: {
    list:     ()                                => ipcRenderer.invoke('workers:list'),
    save:     (w: any)                          => ipcRenderer.invoke('workers:save', w),
    delete:   (id: string)                      => ipcRenderer.invoke('workers:delete', id),
    chatLoad: (id: string)                      => ipcRenderer.invoke('workers:chat-load', id),
    // Scheduled runs: the main process keeps the clock and sends each due worker here.
    schedulerReady: () => ipcRenderer.send('workers:scheduler-ready'),
    dueDone: (workerId: string) => ipcRenderer.send('workers:due-done', workerId),
    onDue: (cb: (worker: any) => void) => {
      const fn = (_e: unknown, worker: any) => cb(worker);
      ipcRenderer.on('workers:due', fn);
      return () => { ipcRenderer.removeListener('workers:due', fn); };
    },
    chatSave: (id: string, msgs: unknown[])     => ipcRenderer.invoke('workers:chat-save', id, msgs),
    vmStatus: ()                                => ipcRenderer.invoke('workers:vm-status'),
    vmExec:   (workerId: string, cmd: string)   => ipcRenderer.invoke('workers:vm-exec', workerId, cmd),
    vmLs:     (workerId: string, subpath?: string) => ipcRenderer.invoke('workers:vm-ls', workerId, subpath),
    vmRead:   (workerId: string, path: string)  => ipcRenderer.invoke('workers:vm-read', workerId, path),
    vmWrite:  (workerId: string, path: string, content: string) => ipcRenderer.invoke('workers:vm-write', workerId, path, content),
    vmImport: (workerId: string, subpath?: string) => ipcRenderer.invoke('workers:vm-import', workerId, subpath),
    vmExport: (workerId: string, path: string) => ipcRenderer.invoke('workers:vm-export', workerId, path),
    // Live Files: main watches the shown folder and says when it changes.
    filesWatch:   (workerId: string, subpath?: string) => ipcRenderer.invoke('workers:files-watch', workerId, subpath),
    filesUnwatch: (workerId: string) => ipcRenderer.invoke('workers:files-unwatch', workerId),
    onFilesChanged: (cb: (ev: { workerId: string; subpath?: string }) => void) => {
      const handler = (_e: any, ev: any) => cb(ev);
      ipcRenderer.on('worker:files-changed', handler);
      return () => { ipcRenderer.removeListener('worker:files-changed', handler); };
    },
    onFilesCommand: (cb: (cmd: any) => void) => {
      const handler = (_e: any, cmd: any) => cb(cmd);
      ipcRenderer.on('worker:files', handler);
      return () => { ipcRenderer.removeListener('worker:files', handler); };
    },
    // Worker Terminal: a real PTY on the worker's computer.
    ptyOpen:   (workerId: string, cols: number, rows: number) => ipcRenderer.invoke('workers:pty-open', workerId, cols, rows),
    ptyWrite:  (id: string, data: string) => ipcRenderer.send('workers:pty-write', id, data),
    ptyResize: (id: string, cols: number, rows: number) => ipcRenderer.send('workers:pty-resize', id, cols, rows),
    ptyKill:   (id: string) => ipcRenderer.invoke('workers:pty-kill', id),
    onPtyData: (cb: (ev: { id: string; data: string }) => void) => {
      const handler = (_e: any, ev: any) => cb(ev);
      ipcRenderer.on('worker:pty-data', handler);
      return () => { ipcRenderer.removeListener('worker:pty-data', handler); };
    },
    onPtyExit: (cb: (ev: { id: string }) => void) => {
      const handler = (_e: any, ev: any) => cb(ev);
      ipcRenderer.on('worker:pty-exit', handler);
      return () => { ipcRenderer.removeListener('worker:pty-exit', handler); };
    },
    onTerminalCommand: (cb: (cmd: any) => void) => {
      const handler = (_e: any, cmd: any) => cb(cmd);
      ipcRenderer.on('worker:terminal', handler);
      return () => { ipcRenderer.removeListener('worker:terminal', handler); };
    },
    searchQuery: (query: string, reqId?: string) => ipcRenderer.invoke('search:query', query, reqId),
    searchCancel: (id?: string) => ipcRenderer.invoke('search:cancel', id),
    onSearchEvent: (cb: (ev: any) => void) => {
      const handler = (_e: any, ev: any) => cb(ev);
      ipcRenderer.on('worker:search', handler);
      return () => { ipcRenderer.removeListener('worker:search', handler); };
    },
    sheetLoad: (workerId: string)               => ipcRenderer.invoke('sheets:load', workerId),
    sheetSave: (workerId: string, data: any)    => ipcRenderer.invoke('sheets:save', workerId, data),
    onSheetCommand: (cb: (cmd: any) => void) => {
      const handler = (_e: any, cmd: any) => cb(cmd);
      ipcRenderer.on('worker:sheets', handler);
      return () => { ipcRenderer.removeListener('worker:sheets', handler); };
    },
    onPointer: (cb: (event: any) => void) => {
      const handler = (_e: any, event: any) => cb(event);
      ipcRenderer.on('worker:pointer', handler);
      return () => { ipcRenderer.removeListener('worker:pointer', handler); };
    },
    onType: (cb: (event: any) => void) => {
      const handler = (_e: any, event: any) => cb(event);
      ipcRenderer.on('worker:type', handler);
      return () => { ipcRenderer.removeListener('worker:type', handler); };
    },
    onDescribe: (cb: (req: any) => void) => {
      const handler = (_e: any, req: any) => cb(req);
      ipcRenderer.on('worker:describe', handler);
      return () => { ipcRenderer.removeListener('worker:describe', handler); };
    },
    describeResult: (payload: any) => ipcRenderer.send('worker:describe-result', payload),
    webviewClick: (wcId: number, kind: string, nx: number, ny: number) => ipcRenderer.send('worker:webview-click', { wcId, kind, nx, ny }),
    webviewType:  (wcId: number, text: string, submit?: boolean) => ipcRenderer.send('worker:webview-type', { wcId, text, submit }),
    webviewDescribe: (wcId: number) => ipcRenderer.invoke('worker:webview-describe', { wcId }),
    browserStateLoad: (scope: string)           => ipcRenderer.invoke('workers:browser-state-load', scope),
    browserStateSave: (scope: string, id: string, data: string, kind?: string) => ipcRenderer.invoke('workers:browser-state-save', scope, id, data, kind),
    registerWebview:   (partition: string, app: string, wcId: number) => ipcRenderer.invoke('workers:webview-register', partition, app, wcId),
    unregisterWebview: (partition: string, app: string, wcId: number) => ipcRenderer.invoke('workers:webview-unregister', partition, app, wcId),
    registerCloudVm:   (partition: string, app: string, vmId: string, apiUrl: string, token: string, homeUrl?: string) => ipcRenderer.invoke('workers:cloudvm-register', partition, app, vmId, apiUrl, token, homeUrl),
    registerLocalVm: (partition: string, app: string, url: string) => ipcRenderer.invoke('workers:localvm-register', partition, app, url),
    unregisterLocalVm: (partition: string, app: string) => ipcRenderer.invoke('workers:localvm-unregister', partition, app),
    unregisterCloudVm: (partition: string, app: string) => ipcRenderer.invoke('workers:cloudvm-unregister', partition, app),
  },

  // ── ACP (AI Completion Provider) ───────────────────────────────
  acp: {
    listProviders: ()            => ipcRenderer.invoke('acp:list-providers'),
    setProvider:   (cfg: any)   => ipcRenderer.invoke('acp:set-provider', cfg),
    healthCheck:   ()            => ipcRenderer.invoke('acp:health-check'),
    listModels:    ()            => ipcRenderer.invoke('acp:list-models'),
    listTools:     ()            => ipcRenderer.invoke('acp:list-tools'),
    chat:          (req: any)   => ipcRenderer.invoke('acp:chat', req),
    stream:        (req: any)   => ipcRenderer.invoke('acp:stream', req),
    stop:          (conversationId?: string) => ipcRenderer.invoke('acp:stop', conversationId),
    /** Runs going in the main process, and ones that ended lately (done: true; end is the last chunk). */
    active:        () => ipcRenderer.invoke('acp:active') as Promise<Array<{ conversationId: string; text: string; done: boolean; end?: string }>>,
    rollbackTurn:  (conversationId: string, timestamp: number) => ipcRenderer.invoke('agent:rollback-turn', conversationId, timestamp),
    getRollbackChanges: (conversationId: string, timestamp: number) => ipcRenderer.invoke('agent:get-rollback-changes', conversationId, timestamp),
    getRollbackPreview: (conversationId: string, timestamp: number) => ipcRenderer.invoke('agent:get-rollback-preview', conversationId, timestamp),
    getSnapshotContent: (snapshotId: string) => ipcRenderer.invoke('agent:get-snapshot-content', snapshotId),
    getInterruptedState: (conversationId: string) => ipcRenderer.invoke('acp:get-interrupted-state', conversationId),

    onStreamChunk: (cb: (chunk: { delta: string; done: boolean }) => void) => {
      const handler = (_e: any, chunk: any) => cb(chunk);
      ipcRenderer.on('acp:stream-chunk', handler);
      return () => { ipcRenderer.removeListener('acp:stream-chunk', handler); };
    },
    onThought: (cb: (data: { content: string }) => void) => {
      const handler = (_e: any, data: any) => cb(data);
      ipcRenderer.on('acp:thought', handler);
      return () => { ipcRenderer.removeListener('acp:thought', handler); };
    },
    /** Pieces of a chat() call made with a streamId: reply text in `delta`, reasoning in `thought`. */
    onChatChunk: (cb: (data: { streamId: string; delta?: string; thought?: string }) => void) => {
      const handler = (_e: any, data: any) => cb(data);
      ipcRenderer.on('acp:chat-chunk', handler);
      return () => { ipcRenderer.removeListener('acp:chat-chunk', handler); };
    },
    onModelCallInfo: (cb: (data: { model: string; toolsCount: number }) => void) => {
      const handler = (_e: any, data: any) => cb(data);
      ipcRenderer.on('acp:model-call-info', handler);
      return () => { ipcRenderer.removeListener('acp:model-call-info', handler); };
    },
    onToolStart: (cb: (record: { toolName: string; toolArgs: Record<string, unknown>; toolCallId?: string }) => void) => {
      const handler = (_e: any, record: any) => {
        if (record.toolName === 'ask_user_question') {
          console.log('[Preload] Received ask_user_question tool-start:', JSON.stringify(record, null, 2));
        }
        cb(record);
      };
      ipcRenderer.on('acp:tool-start', handler);
      return () => { ipcRenderer.removeListener('acp:tool-start', handler); };
    },
    onToolCall: (cb: (record: any) => void) => {
      const handler = (_e: any, record: any) => {
        if (record.toolName === 'ask_user_question') {
          console.log('[Preload] Received ask_user_question tool-call:', JSON.stringify(record, null, 2));
        }
        cb(record);
      };
      ipcRenderer.on('acp:tool-call', handler);
      return () => { ipcRenderer.removeListener('acp:tool-call', handler); };
    },
    onToolUpdate: (cb: (data: { toolName: string; toolCallId?: string; update: string }) => void) => {
      const handler = (_e: any, data: any) => cb(data);
      ipcRenderer.on('acp:tool-update', handler);
      return () => { ipcRenderer.removeListener('acp:tool-update', handler); };
    },
    onOptima: (cb: (data: { event: string; details: string }) => void) => {
      const handler = (_e: any, data: any) => cb(data);
      ipcRenderer.on('acp:optima', handler);
      return () => { ipcRenderer.removeListener('acp:optima', handler); };
    },
    onShowArtifact: (cb: (data: { name: string }) => void) => {
      const handler = (_e: any, data: any) => cb(data);
      ipcRenderer.on('acp:show-artifact', handler);
      return () => { ipcRenderer.removeListener('acp:show-artifact', handler); };
    },
    onShowPlan: (cb: (data: { chatId: string; content: string }) => void) => {
      const handler = (_e: any, data: any) => cb(data);
      ipcRenderer.on('acp:show-plan', handler);
      return () => { ipcRenderer.removeListener('acp:show-plan', handler); };
    },
    onViewSkill: (cb: (data: { name: string }) => void) => {
      const handler = (_e: any, data: any) => cb(data);
      ipcRenderer.on('acp:view-skill', handler);
      return () => { ipcRenderer.removeListener('acp:view-skill', handler); };
    },
    onSkillDetected: (cb: (data: { skillName: string; skillDescription: string; reason: string }) => void) => {
      const handler = (_e: any, data: any) => cb(data);
      ipcRenderer.on('acp:skill-detected', handler);
      return () => { ipcRenderer.removeListener('acp:skill-detected', handler); };
    },
    onSurfaceAction: (cb: (data: any) => void) => {
      const handler = (_e: any, data: any) => cb(data);
      ipcRenderer.on('acp:surface-action', handler);
      return () => { ipcRenderer.removeListener('acp:surface-action', handler); };
    },
    onProtocolLink: (cb: (url: string) => void) => {
      const handler = (_e: any, url: any) => cb(url);
      ipcRenderer.on('acp:protocol-link', handler);
      return () => { ipcRenderer.removeListener('acp:protocol-link', handler); };
    },
    onUsage: (cb: (data: { promptTokens: number; completionTokens: number; totalTokens: number; systemPromptTokens?: number }) => void) => {
      const handler = (_e: any, data: any) => cb(data);
      ipcRenderer.on('acp:usage', handler);
      return () => { ipcRenderer.removeListener('acp:usage', handler); };
    },
    onAgentPermissionRequest: (cb: () => void) => {
      const handler = () => cb();
      ipcRenderer.on('agent:permission-request', handler);
      return () => { ipcRenderer.removeListener('agent:permission-request', handler); };
    },
    agentPermissionResponse: (granted: boolean) => ipcRenderer.invoke('agent:permission-response', granted),
    getPermissionSoundUrl: () => '/sounds/permission.mp3',
    playSound: (soundPath: string) => ipcRenderer.invoke('audio:play-sound', soundPath),
    validateNvidiaModel: (modelId: string, apiKey: string) => ipcRenderer.invoke('acp:validate-nvidia-model', modelId, apiKey),

    // Mission Timeline Events
    removeMissionListeners: () => {
      ipcRenderer.removeAllListeners('acp:mission-step-update');
      ipcRenderer.removeAllListeners('acp:mission-phase-change');
      ipcRenderer.removeAllListeners('acp:mission-complete');
    },
    onMissionStepUpdate: (cb: (data: { conversationId?: string; step: any; timeline: any }) => void) => {
      ipcRenderer.removeAllListeners('acp:mission-step-update');
      ipcRenderer.on('acp:mission-step-update', (_e, data) => cb(data));
    },
    onMissionPhaseChange: (cb: (data: { conversationId?: string; phase: string; timeline: any }) => void) => {
      ipcRenderer.removeAllListeners('acp:mission-phase-change');
      ipcRenderer.on('acp:mission-phase-change', (_e, data) => cb(data));
    },
    onMissionComplete: (cb: (data: { conversationId?: string; timeline: any; steps: any[] }) => void) => {
      ipcRenderer.removeAllListeners('acp:mission-complete');
      ipcRenderer.on('acp:mission-complete', (_e, data) => cb(data));
    },
    onPlanCreated: (cb: (data: { plan: any }) => void) => {
      ipcRenderer.on('acp:plan-created', (_e, data) => cb(data));
    },
    onHitlRequest: (cb: (data: any) => void) => {
      ipcRenderer.removeAllListeners('acp:hitl-request');
      ipcRenderer.on('acp:hitl-request', (_e, data) => {
        cb(data);
      });
    },
    sendHitlResponse: (response: string) => {
      console.log('[Preload] 📤 Sending HITL response to main process:', response);
      ipcRenderer.send('acp:hitl-response', response);
    },
    onHitlResponseProcessed: (cb: (data: { message: string; shouldSendAsMessage: boolean }) => void) => {
      ipcRenderer.removeAllListeners('acp:hitl-response-processed');
      ipcRenderer.on('acp:hitl-response-processed', (_e, data) => {
        cb(data);
      });
    },
    /**
     * Register a callback for sub-agent progress events.
     * Always replaces any previously registered listener to prevent handler stacking.
     */
    onSubAgentProgress: (cb: (event: SubAgentProgressEvent) => void) => {
      const handler = (_e: any, event: any) => cb(event);
      ipcRenderer.on('acp:sub-agent-progress', handler);
      return () => {
        ipcRenderer.removeListener('acp:sub-agent-progress', handler);
      };
    },
    /**
     * Register a callback for high-level spawned sub-agent lifecycle events.
     * These drive the composer "Sub-agent spawned" attachment and Agents panel.
     */
    onSubagentEvent: (cb: (event: any) => void) => {
      const handler = (_e: any, event: any) => cb(event);
      ipcRenderer.on('acp:subagent-event', handler);
      return () => {
        ipcRenderer.removeListener('acp:subagent-event', handler);
      };
    },
    /**
     * Remove sub-agent progress event listener.
     * Call this to clean up the listener when component unmounts.
     */
    removeSubAgentProgressListener: () => {
      ipcRenderer.removeAllListeners('acp:sub-agent-progress');
    },
    onToolCallStart: (cb: (data: { index: number; toolName: string }) => void) => {
      ipcRenderer.on('acp:tool-call-start', (_e, data) => cb(data));
    },
    onToolCallChunk: (cb: (data: { index: number; argumentsDelta: string }) => void) => {
      ipcRenderer.on('acp:tool-call-chunk', (_e, data) => cb(data));
    },
    onToolCallComplete: (cb: (data: { index: number; toolName: string; arguments: Record<string, unknown> }) => void) => {
      ipcRenderer.on('acp:tool-call-complete', (_e, data) => cb(data));
    },

    // Local Execution Events
    onLocalExecutionRequest: (cb: (data: LocalExecutionRequest) => void) => {
      ipcRenderer.on('acp:local-execution-request', (_e, data) => cb(data));
    },
    onLocalExecutionResolved: (cb: (data: { requestId: string; approved: boolean; alwaysAllow: boolean }) => void) => {
      ipcRenderer.on('acp:local-execution-resolved', (_e, data) => cb(data));
    },
    sendLocalExecutionResponse: (response: LocalExecutionResponse) => {
      if (response?.requestId && sentLocalExecutionResponses.has(response.requestId)) {
        return;
      }
      if (response?.requestId) {
        sentLocalExecutionResponses.add(response.requestId);
        setTimeout(() => sentLocalExecutionResponses.delete(response.requestId), 10 * 60 * 1000);
      }
      ipcRenderer.send('acp:local-execution-response', response);
    },
    removeLocalExecutionListeners: () => {
      ipcRenderer.removeAllListeners('acp:local-execution-request');
      ipcRenderer.removeAllListeners('acp:local-execution-resolved');
    },

    // Debate Stream Events
    onDebateStream: (cb: (event: any) => void) => {
      ipcRenderer.on('debate:stream', (_e, event) => cb(event));
    },
    skipDebate: (debateId: string) => ipcRenderer.invoke('debate:skip', debateId),
    removeDebateStreamListener: () => {
      ipcRenderer.removeAllListeners('debate:stream');
    },

    removeStreamListeners: () => {
      ipcRenderer.removeAllListeners('acp:stream-chunk');
      ipcRenderer.removeAllListeners('acp:thought');
      ipcRenderer.removeAllListeners('acp:tool-start');
      ipcRenderer.removeAllListeners('acp:tool-call');
      ipcRenderer.removeAllListeners('acp:tool-update');
      ipcRenderer.removeAllListeners('acp:optima');
      ipcRenderer.removeAllListeners('acp:show-artifact');
      ipcRenderer.removeAllListeners('acp:show-plan');
      ipcRenderer.removeAllListeners('acp:view-skill');
      ipcRenderer.removeAllListeners('acp:skill-detected');
      ipcRenderer.removeAllListeners('acp:surface-action');
      ipcRenderer.removeAllListeners('acp:usage');
      ipcRenderer.removeAllListeners('agent:permission-request');
      // Intentionally NOT removing mission listeners here to allow persistent tracking
      ipcRenderer.removeAllListeners('acp:plan-created');
      // NOTE: acp:hitl-request is intentionally NOT removed here — the chat page
      // registers it once at mount and relies on it persisting across sends/resets.
      ipcRenderer.removeAllListeners('acp:hitl-response-processed');
      ipcRenderer.removeAllListeners('acp:sub-agent-progress');
      ipcRenderer.removeAllListeners('acp:subagent-event');
      ipcRenderer.removeAllListeners('acp:tool-call-start');
      ipcRenderer.removeAllListeners('acp:tool-call-chunk');
      ipcRenderer.removeAllListeners('acp:tool-call-complete');
      // NOTE: acp:local-execution-request is intentionally NOT removed here.
      // The local permission card listener is managed by its own lifecycle
      // in page.tsx via a useEffect. Removing it here would kill the listener
      // during mid-stream resets and prevent the permission card from appearing.
      // NOTE: debate:stream is NOT removed here — it's managed by useDebateStream's
      // own lifecycle (removeDebateStreamListener). Removing it here would kill the
      // debate listener during mid-stream resets and prevent the debate UI from showing.
    },
  },

  // ── Scheduled Tasks ─────────────────────────────────────────────
  scheduledTasks: {
    list:   (projectId?: string) => ipcRenderer.invoke('scheduled-tasks:list', projectId),
    get:    (id: string)        => ipcRenderer.invoke('scheduled-tasks:get', id),
    save:   (task: any)          => ipcRenderer.invoke('scheduled-tasks:save', task),
    delete: (id: string)        => ipcRenderer.invoke('scheduled-tasks:delete', id),
  },

  // ── Chat History ───────────────────────────────────────────────
  history: {
    list:          ()                => ipcRenderer.invoke('history:list'),
    listByProject: (projectId: string) => ipcRenderer.invoke('history:listByProject', projectId),
    load:          (id: string)     => ipcRenderer.invoke('history:load', id),
    save:          (conv: any)      => ipcRenderer.invoke('history:save', conv),
    delete:        (id: string)     => ipcRenderer.invoke('history:delete', id),
    togglePin:     (id: string)     => ipcRenderer.invoke('history:togglePin', id),
    toggleUnread:  (id: string)     => ipcRenderer.invoke('history:toggleUnread', id),
    updateTitle:   (id: string, title: string) => ipcRenderer.invoke('history:updateTitle', id, title),
    setProject:    (id: string, projectId: string | null) => ipcRenderer.invoke('history:setProject', id, projectId),
    search:        (query: string, limit?: number) => ipcRenderer.invoke('history:search', query, limit),
    backfill:      ()                => ipcRenderer.invoke('history:backfill'),
    getVectors:    (limit?: number)  => ipcRenderer.invoke('history:get-vectors', limit),
    // HITL persistence — check for pending approval requests on load
    hitl: {
      getPending: (conversationId: string) => ipcRenderer.invoke('hitl:get-pending', conversationId),
      resolve:    (conversationId: string, requestId: string, approved: boolean) =>
                    ipcRenderer.invoke('hitl:resolve', conversationId, requestId, approved),
    },
  },

  // ── Memory ───────────────────────────────────────────────────────
  memory: {
    saveDirect: (content: string, metadata?: string) => ipcRenderer.invoke('memory:save-direct', content, metadata),
    getGraph: () => ipcRenderer.invoke('memory:get-graph'),
    deleteNode: (id: string) => ipcRenderer.invoke('memory:delete-node', id),
    exportZip: () => ipcRenderer.invoke('memory:export-zip'),
    importMergeGraph: () => ipcRenderer.invoke('memory:import-merge-graph'),
  },

  // ── Skills ───────────────────────────────────────────────────────
  skills: {
    listAll: () => ipcRenderer.invoke('skills:list-all'),
    listCustom: () => ipcRenderer.invoke('skills:list-custom'),
    saveCustom: (data: { name: string; description: string; content: string }) => ipcRenderer.invoke('skills:save-custom', data),
    deleteCustom: (name: string) => ipcRenderer.invoke('skills:delete-custom', name),
    getCustomPath: () => ipcRenderer.invoke('skills:get-custom-path'),
  },

  // ── Artifacts ────────────────────────────────────────────────
  artifacts: {
    list:   (chatId?: string)                            => ipcRenderer.invoke('artifacts:list', chatId),
    read:   (chatId: string, filename: string)           => ipcRenderer.invoke('artifacts:read', chatId, filename),
    write:  (chatId: string, filename: string, content: string) => ipcRenderer.invoke('artifacts:write', chatId, filename, content),
    delete: (chatId: string, filename: string)           => ipcRenderer.invoke('artifacts:delete', chatId, filename),
  },

  // ── Plans ───────────────────────────────────────────────────────
  plans: {
    list:   (chatId: string)                             => ipcRenderer.invoke('plans:list', chatId),
    read:   (chatId: string, filename: string)          => ipcRenderer.invoke('plans:read', chatId, filename),
    write:  (chatId: string, filename: string, content: string) => ipcRenderer.invoke('plans:write', chatId, filename, content),
    delete: (chatId: string, filename: string)          => ipcRenderer.invoke('plans:delete', chatId, filename),
  },

  // ── Projects ────────────────────────────────────────────────────
  projects: {
    list:   () => ipcRenderer.invoke('projects:list'),
    create: (data: { name: string; instructions?: string; path: string, files?: string[] }) => ipcRenderer.invoke('projects:create', data),
    update: (id: string, updates: any) => ipcRenderer.invoke('projects:update', id, updates),
    toggleBookmark: (id: string) => ipcRenderer.invoke('projects:toggleBookmark', id),
    openFolder: (folderPath: string) => ipcRenderer.invoke('projects:openFolder', folderPath),
    delete: (id: string) => ipcRenderer.invoke('projects:delete', id),
    getDefaultPath: () => ipcRenderer.invoke('projects:getDefaultPath'),
    getEverfernPath: () => ipcRenderer.invoke('projects:getEverfernPath'),
    selectFolder: () => ipcRenderer.invoke('projects:selectFolder'),
    selectFiles: () => ipcRenderer.invoke('projects:selectFiles'),
    listFiles: (projectPath: string) => ipcRenderer.invoke('projects:listFiles', projectPath),
    readFile: (projectPath: string, filePath: string) => ipcRenderer.invoke('projects:readFile', projectPath, filePath),
    readFileDataUrl: (projectPath: string, filePath: string) => ipcRenderer.invoke('projects:readFileDataUrl', projectPath, filePath),
  },

  // ── Sites ─────────────────────────────────────────────────────────
  sites: {
    list:   (chatId?: string)                           => ipcRenderer.invoke('sites:list', chatId),
    read:   (chatId: string, filename: string)          => ipcRenderer.invoke('sites:read', chatId, filename),
    write:  (chatId: string, filename: string, content: string) => ipcRenderer.invoke('sites:write', chatId, filename, content),
    delete: (chatId: string, filename?: string)         => ipcRenderer.invoke('sites:delete', chatId, filename),
    openFolder: (chatId: string)                         => ipcRenderer.invoke('sites:open-folder', chatId),
  },

  // ── Terminal Processes ─────────────────────────────────────────────
  terminal: {
    listProcesses: () => ipcRenderer.invoke('terminal:list-processes'),
    killProcess:   (id: string) => ipcRenderer.invoke('terminal:kill-process', id),
    getStatus:     (id: string) => ipcRenderer.invoke('terminal:get-status', id),
  },

  // ── ShowUI Local ──────────────────────────────────────────────────
  showui: {
    install: () => ipcRenderer.invoke('showui:install'),
    launch:  () => ipcRenderer.invoke('showui:launch'),
    onInstallLine: (cb: (data: { line: string, step: number, kind: 'out' | 'err' | 'info' | 'done' | 'fail' }) => void) => {
      ipcRenderer.on('showui:install-line', (_e, data) => cb(data));
    },
    removeInstallListeners: () => ipcRenderer.removeAllListeners('showui:install-line'),
  },

  // ── Vectors ────────────────────────────────────────────────────────
  vectors: {
    search: (query: string, topK?: number, chatId?: string) => ipcRenderer.invoke('vectors:search', query, topK, chatId),
    get: (chatId: string) => ipcRenderer.invoke('vectors:get', chatId),
    delete: (chatId: string) => ipcRenderer.invoke('vectors:delete', chatId),
    stats: () => ipcRenderer.invoke('vectors:stats'),
    indexMessage: (id: string, chatId: string, role: string, content: string, createdAt: number) =>
      ipcRenderer.invoke('vectors:index-message', id, chatId, role, content, createdAt),
    refreshConfig: () => ipcRenderer.invoke('vectors:refresh-config'),
  },

  // ── Database ────────────────────────────────────────────────────────
  db: {
    checkConnection: () => ipcRenderer.invoke('db:checkConnection'),
    checkVectors: () => ipcRenderer.invoke('db:checkVectors'),
  },

  // ── Debug ──────────────────────────────────────────────────────────
  debug: {
    getLastEvent: () => ipcRenderer.invoke('debug:get-last-event'),
    getChatHistory: () => ipcRenderer.invoke('debug:get-chat-history'),
  },

  // ── Integration Management ─────────────────────────────────────────
  integration: {
    getConfig: () => ipcRenderer.invoke('integration:get-config'),
    saveConfig: (config: any) => ipcRenderer.invoke('integration:save-config', config),
    testConnection: (platform: string) => ipcRenderer.invoke('integration:test-connection', platform),
  },

  // ── Providers ──────────────────────────────────────────────────────
  providers: {
    getAll: () => ipcRenderer.invoke('providers:get-all'),
    getModels: (providerType: string) => ipcRenderer.invoke('providers:get-models', providerType),
  },

  // ── MCP servers ────────────────────────────────────────────────────
  mcp: {
    list: () => ipcRenderer.invoke('mcp:list'),
    save: (config: any, previousName?: string) => ipcRenderer.invoke('mcp:save', config, previousName),
    remove: (name: string) => ipcRenderer.invoke('mcp:remove', name),
    setEnabled: (name: string, enabled: boolean) => ipcRenderer.invoke('mcp:set-enabled', name, enabled),
    reconnect: (name: string) => ipcRenderer.invoke('mcp:reconnect', name),
    importJson: (text: string) => ipcRenderer.invoke('mcp:import-json', text),
    onChange: (cb: (status: any[]) => void) => {
      const handler = (_e: any, status: any[]) => cb(status);
      ipcRenderer.on('mcp:changed', handler);
      return () => { ipcRenderer.removeListener('mcp:changed', handler); };
    },
  },

  // ── Tool Settings ──────────────────────────────────────────────────
  toolSettings: {
    get: () => ipcRenderer.invoke('tool-settings:get'),
    set: (config: ToolSettingsConfig) => ipcRenderer.invoke('tool-settings:set', config),
    getBrowsers: () => ipcRenderer.invoke('tool-settings:get-browsers'),
    prepareNavisMainProfileExtension: (startUrl?: string) => ipcRenderer.invoke('navis-extension:prepare-main-profile', startUrl),
    getNavisExtensionStatus: () => ipcRenderer.invoke('navis-extension:status'),
    listSynthesized: () => ipcRenderer.invoke('tool-settings:list-synthesized'),
    deleteSynthesized: (name: string) => ipcRenderer.invoke('tool-settings:delete-synthesized', name),
  },

  // ── Chat Title ─────────────────────────────────────────────────────
  chat: {
    generateTitle: (conversationId: string, firstMessage: string, options?: any) =>
      ipcRenderer.invoke('chat:generate-title', conversationId, firstMessage, options),
    onTitleUpdated: (cb: (data: { conversationId: string; title: string }) => void) => {
      ipcRenderer.on('chat:title-updated', (_e, data) => cb(data));
    },
    removeTitleUpdatedListener: () => {
      ipcRenderer.removeAllListeners('chat:title-updated');
    },
  },

  // ── Generic Event Listeners ────────────────────────────────────────
  on: (channel: string, cb: (data: any) => void) => {
    const wrapper = (_e: any, data: any) => cb(data);
    listenersMap.set(cb, wrapper);
    ipcRenderer.on(channel, wrapper);
    return () => {
      ipcRenderer.removeListener(channel, wrapper);
      listenersMap.delete(cb);
    };
  },
  off: (channel: string, cb?: (data: any) => void) => {
    if (cb) {
      const wrapper = listenersMap.get(cb);
      if (wrapper) {
        ipcRenderer.removeListener(channel, wrapper);
        listenersMap.delete(cb);
        return;
      }
    }
    ipcRenderer.removeAllListeners(channel);
  },

  // ── Screenshot Loader ──────────────────────────────────────────────
  screenshot: {
    /** Load a screenshot from disk by its absolute path. Returns { base64, dataUrl } or { error }. */
    load: (filePath: string) => ipcRenderer.invoke('screenshot:load', filePath),
  },
  openclaw: {
    getConfigs: (workspaceRoot?: string) => ipcRenderer.invoke('openclaw:get-configs', workspaceRoot),
    saveConfigs: (configs: { soul?: string; agents?: string; workspaceRoot?: string }) => ipcRenderer.invoke('openclaw:save-configs', configs),
  },

  toolApprovals: {
    getPolicies: () => ipcRenderer.invoke('tool-approvals:get-all'),
    addPolicy: (policy: { type: 'exact' | 'prefix'; toolName: string; pattern: string }) => ipcRenderer.invoke('tool-approvals:add', policy),
    updatePolicy: (id: string, updates: { type?: 'exact' | 'prefix'; toolName?: string; pattern?: string }) => ipcRenderer.invoke('tool-approvals:update', { id, updates }),
    deletePolicy: (id: string) => ipcRenderer.invoke('tool-approvals:delete', id),
    clearAll: () => ipcRenderer.invoke('tool-approvals:clear-all'),
  },

  // ── Analytics ──────────────────────────────────────────────────────
  analytics: {
    getSummary: () => ipcRenderer.invoke('analytics:get-summary'),
    getModelPricing: () => ipcRenderer.invoke('analytics:get-model-pricing'),
    getModelInfo: (modelId: string) => ipcRenderer.invoke('analytics:get-model-info', modelId),
    recordUsage: (params: {
      conversationId?: string;
      model: string;
      provider: string;
      promptTokens: number;
      completionTokens: number;
      promptTokensCost?: number;
      completionTokensCost?: number;
      imageInputCost?: number;
      imageOutputCost?: number;
      totalCost?: number;
    }) => ipcRenderer.invoke('analytics:record-usage', params),
  },
});

// ── Tool Settings Types ────────────────────────────────────────────

export interface ToolConfig {
  mode: 'local' | 'api';
  headless: boolean;
  apiKey: string;
}

export interface BrowserInfo {
  id: string;
  name: string;
  engine: 'chromium' | 'firefox';
  path: string;
  logo: string;
  supportsExtension: boolean;
}

export interface ToolSettingsConfig {
  webSearch: ToolConfig;
  webCrawl: ToolConfig;
  browserUse: ToolConfig;
  navis: {
    useVision: boolean;
    onlyVision: boolean;
    headless: boolean;
    maxSteps: number;
    useChromeProfile: boolean;
    selectedBrowserId: string;
    useIsolatedBrowser: boolean;
    automationMode: 'extension-first' | 'playwright';
  };
}

// ── Type Export (for renderer use) ────────────────────────────────

export type ElectronAPI = {
  on: (channel: string, callback: (data: unknown) => void) => () => void;
  window: {
    minimize:    () => Promise<void>;
    maximize:    () => Promise<void>;
    close:       () => Promise<void>;
    isMaximized: () => Promise<boolean>;
  };
  system: {
    getUsername:    () => Promise<string>;
    getPlatform:    () => Promise<string>;
    openFilePicker: (options?: { filters?: { name: string; extensions: string[] }[] }) => Promise<{ path: string; name: string; content?: string; base64?: string; mimeType?: string; size?: number; success: boolean, error?: string } | null>;
    openFolderPicker: () => Promise<{ path: string; name: string; success: boolean; error?: string } | null>;
    wipeAccount:    (confirmPhrase?: string) => Promise<{ success: boolean; error?: string }>;
    getPermissionStatus: () => Promise<{ granted: boolean }>;
    grantPermission:     () => Promise<{ success: boolean }>;
    onPermissionRequest: (cb: () => void) => void;
    ollamaStatus:        () => Promise<{ installed: boolean; modelInstalled: boolean }>;
    ollamaInstall:       () => Promise<{ success: boolean; code: number }>;
    ollamaPull:          (modelName: string) => Promise<{ success: boolean; code: number }>;
    pullLocalModelTerminal: (params: { provider?: 'ollama' | 'lmstudio'; modelTag: string }) => Promise<{ success: boolean; provider: string; modelTag: string }>;
    transcribeLocal:     (audioBuffer: ArrayBuffer) => Promise<{ success: boolean; transcription?: string; error?: string }>;
    transcribeAudio:     (audioBuffer: ArrayBuffer, userApiKey?: string) => Promise<{ success: boolean; transcript?: string; error?: string }>;
    openTerminalInstaller: (action: 'install-all' | 'pull-model') => Promise<{ success: boolean }>;
    onOllamaInstallLine: (cb: (data: { line: string, type: 'stdout'|'stderr' }) => void) => void;
    removeOllamaListeners: () => void;
    openExternal: (url: string) => Promise<{ success: boolean; error?: string } | void>;
    fetchMetadata: (url: string) => Promise<{ title?: string; description?: string; favicon?: string } | null>;
    checkWSL:       () => Promise<boolean>;
    getWSLInfo:     () => Promise<{ healthy: boolean; osName?: string; uptime?: string }>;
    startVMDesktop: (opts?: { openUrl?: string; app?: string }) => Promise<{ success: boolean; url?: string; error?: string }>;
    openVMBrowser:  (url: string, app?: string) => Promise<{ success: boolean }>;
    stopVMDesktop:  () => Promise<{ success: boolean }>;
    prewarmVM:      (workerId?: string) => Promise<{ success: boolean }>;
    checkDocker:    () => Promise<boolean>;
    installWSL:     () => Promise<{ success: boolean; warning?: string; error?: string }>;
    setupDockerUbuntu: () => Promise<{ success: boolean; error?: string }>;
    toHostPath:     (pathStr: string) => Promise<string>;
    getVersion:     () => Promise<string>;
    detectHardware: () => Promise<any>;
    getModelRequirements: (params?: any) => Promise<any>;
    getLocalModels: (params?: { provider?: string; baseUrl?: string }) => Promise<{ success: boolean; running: boolean; provider: string; baseUrl: string; hardware: any; installedModels: any[]; recommendedModels: any[]; error?: string }>;
    checkForUpdates: () => Promise<{ hasUpdate: boolean; latestVersion?: string; url?: string; notes?: string; error?: string }>;
    startDispatch:  (config: { sessionId: string, pinCode: string, url: string, apiUrl: string, key: string, token: string, userId: string, isForever?: boolean }) => Promise<{ success: boolean; error?: string }>;
    restoreDispatch: (config: { url: string, apiUrl: string, key: string, token: string, userId: string }) => Promise<{ success: boolean; session?: any; error?: string }>;
    stopDispatch:   () => Promise<{ success: boolean; error?: string }>;
    onDispatchActive: (cb: () => void) => void;
    onDispatchCommand: (cb: (command: string, model?: string) => void) => void;
    broadcastDispatch: (event: string, data: any) => Promise<void>;
    ensureAttachmentInVm: (filePath: string) => Promise<{ success: boolean; error?: string }>;
    openFile: (filePath: string, appPath?: string) => Promise<{ success: boolean; error?: string }>;
    getFileApps: (filePath: string) => Promise<Array<{ name: string; path: string; icon: string }>>;
    readImageDataUrl: (filePath: string) => Promise<{ success: boolean; dataUrl?: string; mimeType?: string; size?: number; path?: string; error?: string }>;
    parsePptx: (filePath: string) => Promise<{ success: boolean; slides?: Array<{ title: string; subtitle: string; points: string[] }>; error?: string }>;
    parseDocx: (filePath: string) => Promise<{ success: boolean; text?: string; error?: string }>;
    parseXlsx: (filePath: string) => Promise<{ success: boolean; csv?: string; error?: string }>;
  };
  tray: {
    showWindow:   () => Promise<{ success: boolean }>;
    hideToTray:   () => Promise<{ success: boolean }>;
    isSupported:  () => Promise<{ supported: boolean }>;
    updateMenu:   () => Promise<{ success: boolean }>;
    onOpenSettings: (cb: () => void) => void;
    removeListeners: () => void;
  };
  autoStart: {
    getStatus:        () => Promise<{ success: boolean; enabled?: boolean; error?: string }>;
    enable:           () => Promise<{ success: boolean; error?: string }>;
    disable:          () => Promise<{ success: boolean; error?: string }>;
    getInfo:          () => Promise<{ success: boolean; info?: { platform: string; method: string; location: string }; error?: string }>;
    validateSupport:  () => Promise<{ success: boolean; validation?: { supported: boolean; reason?: string }; error?: string }>;
  };
  saveConfig: (config: any) => Promise<{ success: boolean; error?: string }>;
  loadConfig: ()            => Promise<{ success: boolean; config: any; error?: string }>;
  voiceOverlay: {
    onStateChange: (cb: (data: { state: 'idle' | 'listening' | 'executing' | 'completed' }) => void) => void;
    removeListeners: () => void;
    sendAudioLevels: (levels: number[]) => void;
    onAudioLevels: (cb: (levels: number[]) => void) => void;
    sendState: (state: 'idle' | 'listening' | 'executing' | 'completed') => void;
  };
  acp: {
    listProviders:         () => Promise<any[]>;
    setProvider:           (cfg: any) => Promise<{ ok: boolean; error?: string }>;
    healthCheck:           () => Promise<{ ok: boolean; error?: string; provider?: string }>;
    listModels:            () => Promise<{ success: boolean; models: string[] }>;
    listTools:             () => Promise<{ success: boolean; tools: { name: string; description: string }[]; error?: string }>;
    chat:                  (req: any) => Promise<any>;
    stream:                (req: any) => Promise<any>;
    rollbackTurn:          (conversationId: string, timestamp: number) => Promise<any>;
    getRollbackChanges:    (conversationId: string, timestamp: number) => Promise<{ files: { path: string; operation: string; timestamp: number }[]; commands: { command: string; reversible: boolean; timestamp: number }[] }>;
    getRollbackPreview:    (conversationId: string, timestamp: number) => Promise<{
      stepNumber: number;
      files: Array<{
        filePath: string;
        operation: 'create' | 'modify' | 'delete';
        contentSizeBytes: number;
        willRestore: boolean;
        warning?: string;
        lastModified?: string;
        snapshotId?: string;
      }>;
      commands: Array<{
        command: string;
        reversible: boolean;
        rollbackCommand?: string;
        linkedSnapshots: number;
      }>;
      totalFilesToRestore: number;
      totalSizeBytes: number;
      hasIrreversibleCommands: boolean;
      hasUnrestorableFiles: boolean;
      riskLevel: 'low' | 'medium' | 'high';
    }>;
    getSnapshotContent:   (snapshotId: string) => Promise<{ contentBefore: string; contentAfter: string } | null>;
    onStreamChunk:         (cb: (chunk: { delta: string; done: boolean }) => void) => void;
    onThought:             (cb: (data: { content: string }) => void) => void;
    onChatChunk:           (cb: (data: { streamId: string; delta?: string; thought?: string }) => void) => () => void;
    onToolStart:           (cb: (record: { toolName: string; toolArgs: Record<string, unknown> }) => void) => void;
    onToolCall:            (cb: (record: any) => void) => void;
    onToolUpdate:          (cb: (data: { toolName: string; toolCallId?: string; update: string }) => void) => void;
    onOptima:              (cb: (data: { event: string; details: string }) => void) => void;
    onShowArtifact:        (cb: (data: { name: string }) => void) => void;
    onShowPlan:            (cb: (data: { chatId: string; content: string }) => void) => void;
    onViewSkill:           (cb: (data: { name: string }) => void) => void;
    onSkillDetected:       (cb: (data: { skillName: string; skillDescription: string; reason: string }) => void) => void;
    onSurfaceAction:       (cb: (data: any) => void) => void;
    onProtocolLink:        (cb: (url: string) => void) => void;
    onAgentPermissionRequest: (cb: () => void) => void;
    agentPermissionResponse: (granted: boolean) => Promise<{ success: boolean }>;
    playSound: (soundPath: string) => Promise<boolean>;
    validateNvidiaModel: (modelId: string, apiKey: string) => Promise<{ valid: boolean; hasVision?: boolean; error?: string }>;
    onMissionStepUpdate: (cb: (data: { conversationId?: string; step: any; timeline: any }) => void) => void;
    onMissionPhaseChange: (cb: (data: { conversationId?: string; phase: string; timeline: any }) => void) => void;
    onMissionComplete: (cb: (data: { conversationId?: string; timeline: any; steps: any[]; thinkingDuration?: { startTime: number; endTime?: number; duration?: number } }) => void) => void;
    onPlanCreated: (cb: (data: { plan: any }) => void) => void;
    onHitlRequest: (cb: (data: any) => void) => void;
    sendHitlResponse: (response: string) => void;
    onHitlResponseProcessed: (cb: (data: { message: string; shouldSendAsMessage: boolean }) => void) => void;
    /**
     * Register a callback for sub-agent progress events.
     * @param cb - Callback that receives SubAgentProgressEvent (see src/app/chat/types.ts)
     */
    onSubAgentProgress: (cb: (event: any) => void) => void;
    onSubagentEvent: (cb: (event: any) => void) => void;
    /**
     * Remove sub-agent progress event listener.
     * Call this to clean up the listener when component unmounts.
     */
    removeSubAgentProgressListener: () => void;
    onToolCallStart:       (cb: (data: { index: number; toolName: string }) => void) => void;
    onToolCallChunk:       (cb: (data: { index: number; argumentsDelta: string }) => void) => void;
    onToolCallComplete:    (cb: (data: { index: number; toolName: string; arguments: Record<string, unknown> }) => void) => void;
    onLocalExecutionRequest: (cb: (data: LocalExecutionRequest) => void) => void;
    onLocalExecutionResolved: (cb: (data: { requestId: string; approved: boolean; alwaysAllow: boolean; conversationId?: string }) => void) => void;
    sendLocalExecutionResponse: (response: LocalExecutionResponse) => void;
    removeLocalExecutionListeners: () => void;
    onDebateStream: (cb: (event: any) => void) => void;
    skipDebate: (debateId: string) => Promise<{ success: boolean }>;
    removeDebateStreamListener: () => void;
    removeStreamListeners: () => void;
    removeMissionListeners: () => void;
  };
  scheduledTasks: {
    list:   (projectId?: string) => Promise<any[]>;
    get:    (id: string)        => Promise<any | null>;
    save:   (task: any)          => Promise<any>;
    delete: (id: string)        => Promise<{ success: boolean; error?: string }>;
  };
  history: {
    list:          () => Promise<any[]>;
    listByProject: (projectId: string) => Promise<any[]>;
    load:          (id: string) => Promise<any>;
    save:          (conv: any)  => Promise<{ success: boolean; error?: string }>;
    delete:        (id: string) => Promise<{ success: boolean; error?: string }>;
    togglePin:     (id: string) => Promise<{ success: boolean; isPinned?: boolean; error?: string }>;
    toggleUnread:  (id: string) => Promise<{ success: boolean; isUnread?: boolean; error?: string }>;
    updateTitle:   (id: string, title: string) => Promise<{ success: boolean; error?: string }>;
    setProject:    (id: string, projectId: string | null) => Promise<{ success: boolean; error?: string }>;
    search:        (query: string, limit?: number) => Promise<any[]>;
    backfill:      () => Promise<{ success: boolean; count?: number; error?: string; message?: string }>;
    getVectors:    (limit?: number) => Promise<any[]>;
    hitl: {
      getPending: (conversationId: string) => Promise<any | null>;
      resolve:    (conversationId: string, requestId: string, approved: boolean) => Promise<{ success: boolean; error?: string }>;
    };
  };
  memory: {
    getGraph: () => Promise<{ nodes: any[]; edges: any[] }>;
    deleteNode: (id: string) => Promise<{ success: boolean; error?: string }>;
    exportZip: () => Promise<{ success: boolean; filePath?: string; error?: string; reason?: string }>;
    importMergeGraph: () => Promise<{ success: boolean; mergedNodesCount?: number; error?: string; reason?: string }>;
    saveDirect: (content: string, metadata?: string) => Promise<{ success: boolean; id?: string; error?: string }>;
  };
  skills: {
    listAll: () => Promise<{ name: string; description: string; path: string }[]>;
    listCustom: () => Promise<{ name: string; description: string; path: string }[]>;
    saveCustom: (data: { name: string; description: string; content: string }) => Promise<{ success: boolean; error?: string }>;
    deleteCustom: (name: string) => Promise<{ success: boolean; error?: string }>;
    getCustomPath: () => Promise<string>;
  };
  artifacts: {
    list:   (chatId?: string) => Promise<any[]>;
    read:   (chatId: string, filename: string) => Promise<string | null>;
    write:  (chatId: string, filename: string, content: string) => Promise<{ success: boolean; error?: string }>;
    delete: (chatId: string, filename: string) => Promise<{ success: boolean }>;
  };
  plans: {
    list:   (chatId: string) => Promise<string[]>;
    read:   (chatId: string, filename: string) => Promise<string | null>;
    write:  (chatId: string, filename: string, content: string) => Promise<{ success: boolean; error?: string }>;
    delete: (chatId: string, filename: string) => Promise<{ success: boolean }>;
  };
  projects: {
    list:   () => Promise<any[]>;
    create: (data: { name: string; instructions?: string; path: string, files?: string[] }) => Promise<{ success: boolean; project?: any; error?: string }>;
    update: (id: string, updates: any) => Promise<{ success: boolean; project?: any; error?: string }>;
    toggleBookmark: (id: string) => Promise<{ success: boolean; isBookmarked?: boolean; error?: string }>;
    openFolder: (folderPath: string) => Promise<{ success: boolean; error?: string }>;
    delete: (id: string) => Promise<{ success: boolean; error?: string }>;
    getDefaultPath: () => Promise<string>;
    getEverfernPath: () => Promise<string>;
    selectFolder: () => Promise<string | null>;
    selectFiles: () => Promise<string[]>;
    listFiles: (projectPath: string) => Promise<{ files: string[] }>;
    readFile: (projectPath: string, filePath: string) => Promise<string | null>;
    readFileDataUrl: (projectPath: string, filePath: string) => Promise<{ success: boolean; dataUrl?: string; mimeType?: string; size?: number; error?: string }>;
  };
  sites: {
    list:   (chatId?: string) => Promise<any[]>;
    read:   (chatId: string, filename: string) => Promise<string | null>;
    write:  (chatId: string, filename: string, content: string) => Promise<{ success: boolean; error?: string }>;
    delete: (chatId: string, filename?: string) => Promise<{ success: boolean }>;
    openFolder: (chatId: string) => Promise<void>;
  };
  terminal: {
    listProcesses: () => Promise<{ id: string; commandLine: string; status: 'running' | 'done'; exitCode?: number | null; bufferSize: number }[]>;
    killProcess:   (id: string) => Promise<{ success: boolean }>;
    getStatus:     (id: string) => Promise<{ success: boolean; status?: 'running' | 'done' | 'completed' | 'failed' | 'terminated'; output?: string; exitCode?: number | null; cwd?: string; error?: string }>;
  };
  showui: {
    install: () => Promise<{ success: boolean; showuiDir?: string; error?: string }>;
    launch:  () => Promise<{ success: boolean; error?: string }>;
    onInstallLine: (cb: (data: { line: string, step: number, kind: 'out' | 'err' | 'info' | 'done' | 'fail' }) => void) => void;
    removeInstallListeners: () => void;
  };
  vectors: {
    search: (query: string, topK?: number, chatId?: string) => Promise<any[]>;
    get: (chatId: string) => Promise<any[]>;
    delete: (chatId: string) => Promise<{ success: boolean; error?: string }>;
    stats: () => Promise<{ messageCount: number; storageSize: number; dimensionCount: number | null }>;
    indexMessage: (id: string, chatId: string, role: string, content: string, createdAt: number) => Promise<{ success: boolean; error?: string }>;
    refreshConfig: () => Promise<{ success: boolean; error?: string }>;
  };
  db: {
    checkConnection: () => Promise<{ success: boolean; details?: string; error?: string }>;
    checkVectors: () => Promise<{ success: boolean; count?: number; details?: string; error?: string }>;
  };
  debug: {
    getLastEvent: () => Promise<any>;
    getChatHistory: () => Promise<any>;
  };
  integration: {
    getConfig: () => Promise<{
      telegram: {
        enabled: boolean;
        botToken: string;
        webhookUrl?: string;
        connected: boolean;
        model?: string;
        provider?: string;
        requireApproval?: boolean;
        approvalCode?: string;
        approvedUsers?: string[];
        botUsername?: string;
      };
      discord: {
        enabled: boolean;
        botToken: string;
        applicationId: string;
        webhookUrl?: string;
        connected: boolean;
      };
    }>;
    saveConfig: (config: any) => Promise<void>;
    testConnection: (platform: string) => Promise<boolean>;
  };
  providers: {
    getAll: () => Promise<ProviderMeta[]>;
    getModels: (providerType: string) => Promise<FlatModelEntry[]>;
  };
  mcp: {
    list: () => Promise<any[]>;
    save: (config: any, previousName?: string) => Promise<{ success: boolean; data?: number; error?: string }>;
    remove: (name: string) => Promise<{ success: boolean; error?: string }>;
    setEnabled: (name: string, enabled: boolean) => Promise<{ success: boolean; error?: string }>;
    reconnect: (name: string) => Promise<{ success: boolean; error?: string }>;
    importJson: (text: string) => Promise<{ success: boolean; data?: string[]; error?: string }>;
    onChange: (cb: (status: any[]) => void) => () => void;
  };
  toolSettings: {
    get: () => Promise<ToolSettingsConfig>;
    set: (config: ToolSettingsConfig) => Promise<{ success: boolean }>;
    getBrowsers: () => Promise<BrowserInfo[]>;
    prepareNavisMainProfileExtension: (startUrl?: string) => Promise<{
      success: boolean;
      message: string;
      extensionPath: string;
      connected: boolean;
      browserName?: string;
      browserEngine?: 'chrome' | 'firefox';
      installInstructions?: string[];
    }>;
    getNavisExtensionStatus: () => Promise<{
      listening: boolean;
      port: number;
      connectedExtensions: number;
      connected: boolean;
      extensionPath: string;
      chromeExtensionPath?: string;
      firefoxExtensionPath?: string;
      sourceDir?: string;
    }>;
    listSynthesized: () => Promise<any[]>;
    deleteSynthesized: (name: string) => Promise<{ success: boolean; error?: string }>;
  };
  chat: {
    generateTitle: (conversationId: string, firstMessage: string, options?: any) => Promise<{ queued: boolean }>;
  };
  screenshot: {
    /** Load a screenshot from disk by absolute path. Returns { base64, dataUrl } or { error }. */
    load: (filePath: string) => Promise<{ base64?: string; dataUrl?: string; error?: string }>;
  };
  openclaw: {
    getConfigs: (workspaceRoot?: string) => Promise<{ soul: string; agents: string }>;
    saveConfigs: (configs: { soul?: string; agents?: string; workspaceRoot?: string }) => Promise<{ success: boolean; error?: string }>;
  };

  toolApprovals: {
    getPolicies: () => Promise<Array<{ id: string; type: 'exact' | 'prefix'; toolName: string; pattern: string; createdAt: string }>>;
    addPolicy: (policy: { type: 'exact' | 'prefix'; toolName: string; pattern: string }) => Promise<any>;
    updatePolicy: (id: string, updates: { type?: 'exact' | 'prefix'; toolName?: string; pattern?: string }) => Promise<any>;
    deletePolicy: (id: string) => Promise<{ success: boolean }>;
    clearAll: () => Promise<{ success: boolean }>;
  };
  analytics: {
    getSummary: () => Promise<{ success: boolean; data?: any; error?: string }>;
    getModelPricing: () => Promise<{ success: boolean; data?: any[]; error?: string }>;
    getModelInfo: (modelId: string) => Promise<{ success: boolean; data?: { contextWindow: number; inputCostPer1M: number; outputCostPer1M: number }; error?: string }>;
    recordUsage: (params: {
      conversationId?: string;
      model: string;
      provider: string;
      promptTokens: number;
      completionTokens: number;
      promptTokensCost?: number;
      completionTokensCost?: number;
      imageInputCost?: number;
      imageOutputCost?: number;
      totalCost?: number;
    }) => Promise<{ success: boolean; error?: string }>;
  };
};
