/** Preserve the server's control state so the workbench can explain a rejected request. */
export class HarmonyRequestError extends Error {
  readonly nativeVideoUnavailable: boolean;
  private readonly videoLibrary?: string;
  private readonly missingVideoSymbol?: string;
  readonly code?: string;
  readonly controlStatus?: "stopping" | "recovering";
  readonly needsReleaseConfirmation: boolean;
  readonly signatureRejected: boolean;
  readonly deviceErrorCode?: string;
  private readonly ownedByAnotherInstance: boolean;
  private readonly reason?: string;

  constructor(value: unknown, status: number) {
    const error = value && typeof value === "object" ? value as { code?: unknown; message?: unknown; retryable?: unknown; details?: { state?: unknown; reason?: unknown; deviceErrorCode?: unknown; ownerPid?: unknown; library?: unknown; missingSymbol?: unknown } } : undefined;
    super(typeof value === "string" ? value : typeof error?.message === "string" ? error.message : `Request failed (${status})`);
    this.code = typeof error?.code === "string" ? error.code : undefined;
    this.reason = typeof error?.details?.reason === "string" ? error.details.reason : undefined;
    this.nativeVideoUnavailable = this.code === "CAPABILITY_UNAVAILABLE" && ["debug-video-library-unavailable", "debug-video-abi-incompatible", "debug-video-start-failed"].includes(this.reason ?? "");
    this.videoLibrary = typeof error?.details?.library === "string" ? error.details.library.slice(0, 120) : undefined;
    this.missingVideoSymbol = typeof error?.details?.missingSymbol === "string" && /^[_A-Za-z][_A-Za-z0-9.$]{1,255}$/.test(error.details.missingSymbol) ? error.details.missingSymbol : undefined;
    this.ownedByAnotherInstance = error?.code === "DEVICE_BUSY" && Number.isSafeInteger(error.details?.ownerPid) && (error.details?.ownerPid as number) > 0;
    this.signatureRejected = error?.code === "COMMAND_FAILED" && error.details?.reason === "signature-rejected";
    this.deviceErrorCode = typeof error?.details?.deviceErrorCode === "string" && /^\d{1,12}$/.test(error.details.deviceErrorCode)
      ? error.details.deviceErrorCode : undefined;
    if (error?.code === "DEVICE_BUSY" && (error.details?.state === "stopping" || error.details?.state === "recovering")) {
      this.controlStatus = error.details.state;
    }
    this.needsReleaseConfirmation = this.controlStatus === "recovering" && error?.retryable !== true;
  }

  messageFor(chinese: boolean): string {
    if (this.reason === "debug-video-abi-incompatible") return (chinese
      ? "原生投屏库与设备系统不兼容，缺少动态链接符号"
      : "The native video library is incompatible with the device; a dynamic symbol is missing")
      + (this.missingVideoSymbol ? `: ${this.missingVideoSymbol}` : ".")
      + (this.videoLibrary ? ` (${this.videoLibrary})` : "")
      + (chinese ? "。请更新 Piora 后重新连接设备；投屏只使用应用内置库。"
        : ". Update Piora and reconnect the device; video uses only the bundled library.");
    if (this.reason === "debug-video-library-unavailable") return chinese
      ? "没有找到匹配且完整的原生投屏库。请修复或更新 Piora；UiTest 7.0 需要内置 6.6 或更新版本库。"
      : "No matching, verified native video library is available. Repair or update Piora; UiTest 7.0 requires the bundled 6.6 or newer library.";
    if (this.reason === "debug-video-start-failed") return (chinese
      ? "原生投屏服务未能启动。请核对设备版本与投屏库，具体加载错误可在诊断中查看。"
      : "The native video service could not start. Check the device and library versions; loader evidence is included in diagnostics.")
      + (this.videoLibrary ? ` (${this.videoLibrary})` : "");
    if (this.reason === "debug-video-sdk-missing") return chinese
      ? "未找到原生投屏运行时。请修复或更新 Piora 后重新连接；正常安装无需额外安装 DevEco Studio。"
      : "The native video runtime is missing. Repair or update Piora and reconnect; a normal installation does not require DevEco Studio.";
    if (this.ownedByAnotherInstance && !this.controlStatus) return chinese
      ? "设备正在被另一个 Piora 实例使用。请先在该实例中结束设备操作，再重试。"
      : "Another Piora instance is using this device. End device operations in that instance, then retry.";
    if (this.reason === "debug-video-busy") return chinese
      ? "其他开发工具正在使用这台手机的视频通道。请关闭其投屏后重新连接，Piora 不会强行停止其他工具。"
      : "Another development tool is using this phone's video channel. Close its mirror and reconnect.";
    if (this.reason === "debug-video-unavailable") return chinese
      ? "HDC 实时视频通道连接失败。请查看连接诊断并核对投屏库与设备版本；此通道无需在手机上打开 Piora 共享屏幕。"
      : "The HDC video channel failed. Check Diagnostics and the native library/device versions; this channel does not need the phone's Piora sharing app.";
    if (this.code === "CAPABILITY_UNAVAILABLE" && ["mirror-awaiting-video", "mirror-stream-closed", "mirror-component-missing"].includes(this.reason ?? "")) return chinese
      ? "实时视频尚未建立。请点击“启用实时投屏”，在手机上确认屏幕共享后重新连接。"
      : "Live video has not started. Enable live video, confirm screen sharing on the phone, then reconnect.";
    if (this.reason === "local-file-unavailable") return chinese
      ? "设备工具无法读取电脑上的文件。请确认文件仍存在且可读；超长路径会先通过私有临时副本传输。"
      : "The device tool could not read the local file. Confirm it exists and is readable; long paths use a private temporary copy.";
    if (this.reason === "local-file-staging-unavailable") return chinese
      ? "无法建立安全的本地传输临时目录或副本。请检查临时目录权限和可用磁盘空间，然后重试。"
      : "A private local transfer directory or copy could not be prepared. Check temporary directory permissions and free disk space.";
    if (this.reason === "local-file-staging-cleanup-failed") return chinese
      ? "本地传输临时文件未能清理，操作未标记为成功。请关闭占用临时文件的程序后重试。"
      : "Private local transfer files could not be removed. The operation was not marked successful; close programs holding those files and retry.";
    if (this.reason === "local-file-changed") return chinese ? "本地文件在传输准备时发生变化，请重新选择文件后重试。" : "The local file changed during transfer preparation. Select it again and retry.";
    if (this.reason === "local-file-destination-exists") return chinese ? "本地下载目标已存在，未覆盖文件。" : "The local download destination already exists; it was not overwritten.";
    if (this.code === "CAPABILITY_UNAVAILABLE" && this.reason === "database-active-journal") return chinese
      ? "数据库带有 WAL 或 journal 文件，暂时无法验证一致性，未读取数据。请使用应用导出的一致备份；停止写入或关闭数据库后，系统仍可能保留这些文件。"
      : "WAL or journal files prevent verification of a consistent snapshot. No data was read. Use a consistent backup exported by the app; these files may remain after writes stop or the database closes.";
    if (this.code === "CAPABILITY_UNAVAILABLE" && this.reason === "database-directory-truncated") return chinese
      ? "数据库所在目录超出扫描上限，无法核实快照一致性，未读取数据。请使用应用导出的一致备份。"
      : "The database directory exceeds the scan limit, so snapshot consistency could not be verified. No data was read. Use a consistent backup exported by the app.";
    if (this.code === "STALE_SNAPSHOT" && this.reason === "database-id-expired") return chinese
      ? "数据库列表已更新，请重新扫描并选择该应用的数据库。"
      : "The database list changed. Rescan and select the application's database again.";
    if (this.code === "STALE_SNAPSHOT" && this.reason === "database-file-unavailable") return chinese
      ? "数据库文件已变化、不可读取或超过 64 MiB 快照上限，未读取数据。请重新扫描，或使用应用导出的一致备份。"
      : "The database file changed, became unreadable or exceeds the 64 MiB snapshot limit. No data was read. Rescan or use a consistent backup exported by the app.";
    if (this.code === "STALE_SNAPSHOT" && this.reason === "database-changed-during-capture") return chinese
      ? "数据库在采集过程中发生了变化，已丢弃本次副本。请停止写入后刷新，或使用应用导出的一致备份。"
      : "The database changed during capture; the copies were discarded. Stop writes and refresh, or use a consistent backup exported by the app.";
    if (this.code === "COMMAND_FAILED" && this.reason === "hdc-channel-not-ready") return chinese
      ? "设备调试通信尚未就绪。请重新连接 USB 并确认手机调试授权，或检查无线连接，然后刷新设备。"
      : "Device debugging communication is not ready. Reconnect USB and confirm debugging authorization, or check Wi-Fi, then refresh devices.";
    if (this.reason === "hap-preview-changed") return chinese ? "安装包在预览后发生了变化，未发送安装命令。请重新预览并确认。" : "The package changed after preview. No install command was sent. Preview and confirm it again.";
    if (this.reason === "hap-preview-invalid") return chinese ? "无法读取此 HAP 的应用信息，请选择有效的 HAP 安装包。" : "Cannot read this HAP's application metadata. Select a valid HAP package.";
    if (chinese && this.code === "CAPABILITY_UNAVAILABLE" && this.reason === "inaccessible") return "无法读取这个设备目录：当前调试连接没有访问权限。请使用可访问的目录；调试应用沙箱需要调试签名且应用已启动。";
    if (chinese && this.code === "CAPABILITY_UNAVAILABLE" && this.reason === "missing") return "设备路径不存在，请检查完整路径。";
    if (this.reason === "recording-stream-unavailable") return chinese
      ? "手机端视频服务未运行，请在手机上打开 Piora 投屏并点开始共享，然后重新录屏。"
      : "The phone video service is not running. Open Piora screen sharing on the phone, tap Start sharing, then record again.";
    if (this.reason === "system-recording-not-transferred") return chinese
      ? "录屏已保存在手机图库，但没能传到电脑。请在手机图库中查看，或重新连接设备后再试。"
      : "The recording was saved in the phone gallery but could not be transferred to this computer. Check the phone gallery, or reconnect the device and try again.";
    if (this.reason === "system-recording-retrieval-not-found") return chinese
      ? "没有找到录屏文件，请确认手机上已停止录屏后再试。"
      : "The recording file was not found. Make sure the recording is stopped on the phone, then try again.";
    if (this.reason === "system-recording-stop-unconfirmed") return chinese
      ? "无法确认手机系统录屏已停止，也没找到录屏文件。请在手机上检查并手动停止录屏，录好的视频会保存在手机图库。"
      : "Piora could not confirm that the phone's system recording stopped, and the file was not found. Check the phone and stop the recording there; the video is kept in the phone gallery.";
    if (this.reason === "system-recording-start-unconfirmed") return chinese
      ? "已向手机发送系统录屏指令，但无法确认录屏是否开始。请在手机上手动停止录屏，然后点击“我已停止，取回录屏”。"
      : "The system recording command was sent, but Piora could not confirm that recording started. Stop the recording on the phone, then select “I stopped it, retrieve recording”.";
    if (this.code === "CAPABILITY_UNAVAILABLE" && this.reason === "mirror-package-invalid") return chinese
      ? "投屏组件缺少可用的前台入口。请重新安装有效的投屏组件。"
      : "The capture package has no supported foreground entry. Reinstall a valid capture component.";
    if (this.code === "CAPABILITY_UNAVAILABLE" && this.reason === "mirror-local-signing-unavailable") return chinese
      ? "无法为当前手机生成私有投屏组件。请提供已有签名配置，或自行安装 DevEco CLI、通过 PIORA_DEVECO_CLI_PATH 指定其 cli.js 并登录，然后保持手机连接和解锁后重试。"
      : "Piora could not create the private capture component. Supply an existing signing descriptor, or install DevEco CLI separately, set PIORA_DEVECO_CLI_PATH to its cli.js, and sign in. Keep the phone connected and unlocked, then retry.";
    if (this.code === "CAPABILITY_UNAVAILABLE" && this.reason === "mirror-private-package-invalid") return chinese
      ? "本机签名后的投屏组件与随包版本不一致，未向手机发送安装命令。请重新安装 Piora 后重试。"
      : "The locally signed capture component differs from the bundled version. No install command was sent. Reinstall Piora and try again.";
    if (this.code === "OBSERVATION_UNAVAILABLE" && this.reason === "mirror-device-identity-unavailable") return chinese
      ? "无法确认当前手机是否包含在 DevEco 调试 Profile 中，未发送安装命令。请重新连接手机后重试。"
      : "Piora could not verify that this phone is included in the DevEco debug profile. No install command was sent. Reconnect the phone and try again.";
    if (this.code === "OBSERVATION_UNAVAILABLE" && this.reason === "mirror-uninstallation-unverified") return chinese
      ? "旧投屏组件卸载后仍能被设备读取，已停止安装新版本。请在手机上确认旧组件已移除后重试。"
      : "The old capture component was still visible after uninstall, so the new version was not installed. Confirm its removal on the phone and try again.";
    if (this.code === "OBSERVATION_UNAVAILABLE" && this.reason === "mirror-installation-unverified") return chinese
      ? "投屏组件已安装，但版本或启动入口尚未核实，因此未启动。请刷新应用信息后重新初始化。"
      : "The capture package was installed, but its version or entry could not be verified. It was not launched. Refresh application information and initialize again.";
    if (this.signatureRejected) return (chinese
      ? "设备拒绝安装：HAP 签名校验未通过。请使用对这台设备有效的签名包，然后重试。"
      : "Installation rejected: the HAP signature is invalid for this device. Use a package signed for this device, then retry.")
      + (this.deviceErrorCode ? ` (${this.deviceErrorCode})` : "");
    if (this.code === "SCREEN_LOCKED" && this.reason === "app-launch-locked") return (chinese
      ? "手机已锁屏，设备拒绝启动应用。请在手机上手动解锁，再重新启动。"
      : "The locked phone rejected the app launch. Unlock it on the phone, then launch again.")
      + (this.deviceErrorCode ? ` (${this.deviceErrorCode})` : "");
    if (this.code === "SCREEN_LOCKED") return chinese
      ? "手机已锁屏。请手动解锁并保持亮屏，然后重试实时投屏。"
      : "The phone is locked. Unlock it and keep the screen on, then retry live mirroring.";
    if (this.controlStatus === "stopping") return chinese
      ? "设备正在停止操作，请等待清理完成后重试。"
      : "Device operations are stopping. Wait for cleanup to finish, then try again.";
    if (this.needsReleaseConfirmation) return chinese
      ? "上次设备操作的清理尚未确认，请在投屏窗口点击“检查并恢复设备”。"
      : "Cleanup from the previous operation is unconfirmed. Choose Check and recover device in the mirror window.";
    if (this.controlStatus === "recovering") return chinese
      ? "正在清理上次设备操作，完成后会自动重连投屏。"
      : "Cleaning up the previous device operation. The mirror will reconnect automatically when cleanup finishes.";
    if (this.ownedByAnotherInstance) return chinese
      ? "设备正在被另一个 Piora 实例使用。请先在该实例中结束设备操作，再重试。"
      : "Another Piora instance is using this device. End device operations in that instance, then retry.";
    return this.message;
  }
}
