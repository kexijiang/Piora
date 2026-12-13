import { app, dialog, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import { join } from "node:path";
import { exportRequest, loadOfficeFile, saveStudioExport, selectedDeviceBridge } from "./studio-io.js";

/** In development the web process can outlive Electron. Each installed desktop
 * instead owns a server-host which drains the Studio registry itself. */
export async function disconnectDevelopmentPhone(url: string, header: string, token: string) {
  if (app.isPackaged) return;
  await fetch(new URL("/api/studio",url), {
    method:"POST",headers:{[header]:token,"Content-Type":"application/json"},
    body:JSON.stringify({action:"phone.stop"}),signal:AbortSignal.timeout(3_000),
  }).catch(() => {});
}

export function registerStudioHandlers(owner: (event: IpcMainInvokeEvent) => BrowserWindow | null,
  token: () => string | undefined, server: () => URL | undefined, header:string) {
  for (const action of ["save","select-android"]) ipcMain.removeHandler("pi:studio-" + action);
  const requireWindow = (event: IpcMainInvokeEvent) => {
    const window = owner(event);
    if (!window || window.isDestroyed()) throw new Error("Untrusted Studio request");
    return window;
  };
  ipcMain.handle("pi:studio-save", async (event, input: unknown) => {
    const window = requireWindow(event);
    const request = exportRequest(input);
    const { canceled, filePath } = await dialog.showSaveDialog(window, {
      title: app.getLocale().startsWith("zh") ? "保存工作室文件" : "Save Studio file",
      defaultPath:join(app.getPath("downloads"),request.name),
      filters:[{ name: request.extension.toUpperCase(), extensions:[request.extension] }],
      properties:["showOverwriteConfirmation","createDirectory","dontAddToRecent"],
    });
    if (canceled || !filePath) return false;
    requireWindow(event);
    if ("office" in request) {
      const base = server(), secret = token();
      if (!base || !secret) throw new Error("Piora is restarting");
      try {
        const text = await loadOfficeFile(base,header,secret,request.office);
        requireWindow(event);
        await saveStudioExport(filePath,{extension:request.extension,text});
      } catch (error) { return {error:error instanceof Error ? error.message : "Office export failed"}; }
    } else await saveStudioExport(filePath,request);
    return true;
  });
  ipcMain.handle("pi:studio-select-android", async event => {
    const window = requireWindow(event);
    const selection = await dialog.showOpenDialog(window,{
      title: app.getLocale().startsWith("zh") ? "选择 Android SDK 的 platform-tools 中的 adb" : "Choose adb in Android SDK platform-tools",
      properties:["openFile","noResolveAliases","dontAddToRecent"],
      ...(process.platform === "win32" ? { filters:[{ name:"Android Debug Bridge",extensions:["exe"] }] } : {}),
    });
    const secret = token();
    if (selection.canceled || !selection.filePaths[0] || !secret) return null;
    requireWindow(event);
    return selectedDeviceBridge(selection.filePaths[0],secret);
  });
}
