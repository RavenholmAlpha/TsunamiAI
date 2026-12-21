import { useEffect, useRef, useState } from "react";
import type { HostConnectionState, Language } from "../shared/contracts";

/** The state while the app is cut off from its background service. */
export function useHostInterruption(
  onReconnected: () => void,
): HostConnectionState | undefined {
  const [state, setState] = useState<HostConnectionState>();
  const interrupted = useRef(false);
  useEffect(() => {
    const host = window.tsunami?.hostConnection;
    if (!host) return;
    const unsubscribe = host.onState(setState);
    void host.state().then((now) => setState((newer) => newer ?? now));
    return unsubscribe;
  }, []);
  useEffect(() => {
    if (!state) return;
    if (state.state !== "connected") interrupted.current = true;
    else if (interrupted.current) {
      interrupted.current = false;
      onReconnected();
    }
  }, [state, onReconnected]);
  return state?.state === "connected" ? undefined : state;
}

export function HostStatusBanner({
  interruption,
  language,
  starting = false,
}: {
  interruption: HostConnectionState;
  language: Language;
  /** The app has just been opened, so there is nothing to continue yet. */
  starting?: boolean;
}) {
  const zh = language === "zh-CN";
  const [ending, setEnding] = useState(false);
  /** The process that the app could not end: it was no longer the Host for certain. */
  const [spared, setSpared] = useState<number>();
  if (interruption.state === "connecting")
    return (
      <div className="host-status" role="status">
        {starting
          ? zh
            ? "正在启动后台服务…"
            : "Starting the background service…"
          : zh
            ? "正在重新连接后台服务，连上后会自动继续…"
            : "Reconnecting to the background service. Everything continues once it is back…"}
      </div>
    );
  if (interruption.state === "unresponsive") {
    const { pid } = interruption;
    const end = async () => {
      setEnding(true);
      const ended = await window.tsunami.hostConnection?.restart();
      setEnding(false);
      setSpared(ended ? undefined : pid);
    };
    // A process that is not the Host for certain is not named, and nobody is told to end it.
    const known = pid !== undefined && pid !== spared;
    return (
      <div className="host-status" role="alert">
        <span>
          {ending
            ? zh
              ? "正在结束没有回应的后台服务，最多需要 20 秒左右，然后会启动新的…"
              : "Ending the background service that does not answer. This takes up to about 20 seconds; then a new one starts…"
            : known
              ? zh
                ? `后台服务（进程 ${pid}）正在运行，但有一段时间没有回应应用了。它可能很忙，也可能卡住了；一旦恢复，这条提示会自动消失。如果一直不恢复，可以结束它并启动新的后台服务：正在运行的任务和文献导入会中断，已经保存的内容不受影响。`
                : `The background service (process ${pid}) is running but has not answered the app for a while. It may be busy or stuck; this message disappears as soon as it answers. If it does not recover, you can end it and start a new one: running tasks and literature imports are interrupted, and everything already saved is kept.`
              : zh
                ? "后台服务没有回应，应用也无法确认它是哪个进程，所以没有结束任何进程。它可能很忙，也可能卡住了；一旦恢复，这条提示会自动消失。如果一直不恢复，请重新启动电脑。"
                : "The background service does not answer, and the app cannot tell for certain which process it is, so it has ended none. It may be busy or stuck; this message disappears as soon as it answers. If it does not recover, restart the computer."}
        </span>
        {known && (
          <button type="button" disabled={ending} onClick={() => void end()}>
            {zh ? "结束并重新启动" : "End and restart"}
          </button>
        )}
      </div>
    );
  }
  return (
    <div className="host-status" role="alert">
      <span>
        {zh
          ? `后台服务没有运行，多次尝试启动都没有成功。原因：${interruption.reason}`
          : `The background service is not running, and several attempts to start it failed. Reason: ${interruption.reason}`}
      </span>
      <button
        type="button"
        onClick={() => void window.tsunami.hostConnection?.retry()}
      >
        {zh ? "重试" : "Try again"}
      </button>
    </div>
  );
}
