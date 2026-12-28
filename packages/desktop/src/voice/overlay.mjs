import { fileURLToPath } from 'node:url'

// No microphone, navigation or renderer access to the main window's bridge.
export function voiceOverlay(BrowserWindow, screen, ipcMain, controller) {
  let view,
    ready = false,
    latest = ''
  function close() {
    const old = view
    view = undefined
    ready = false
    if (old && !old.isDestroyed()) old.destroy()
  }
  function render() {
    if (!view || !ready) return
    view.webContents.send('pulse:voice-command', { type: 'caption', status: latest })
    if (!view.isVisible()) view.showInactive()
  }
  function update() {
    if (!controller.worker || controller.dictation || !controller.activeUntil || controller.closed) {
      close()
      return
    }
    latest = controller.status
    if (view) {
      render()
      return
    }
    const { workArea: r } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    const win = (view = new BrowserWindow({
      width: 320,
      height: 68,
      x: Math.round(r.x + (r.width - 320) / 2),
      y: r.y + 18,
      show: false,
      frame: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      focusable: false,
      webPreferences: {
        preload: fileURLToPath(new URL('./audio-preload.cjs', import.meta.url)),
        sandbox: true,
        nodeIntegration: false,
        contextIsolation: true,
        partition: 'pulse-voice-indicator',
      },
    }))
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (e) => e.preventDefault())
    win.on('closed', () => {
      if (view === win) {
        view = undefined
        ready = false
      }
    })
    void win.loadFile(fileURLToPath(new URL('./overlay.html', import.meta.url))).then(
      () => {
        if (view === win) {
          ready = true
          render()
        }
      },
      () => {
        if (view === win) close()
      },
    )
  }
  const action = (event, data) => {
    if (!view || event.sender !== view.webContents || event.senderFrame !== event.sender.mainFrame) return
    if (data?.type === 'end') controller.endConversation()
    if (data?.type === 'stop') {
      controller.stopPlayback()
      controller.setStatus('已停止播报')
    }
  }
  ipcMain.on('pulse:voice-audio', action)
  return {
    update,
    close() {
      ipcMain.removeListener('pulse:voice-audio', action)
      close()
    },
  }
}
