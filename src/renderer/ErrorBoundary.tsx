import { Component, type ErrorInfo, type ReactNode } from "react";

interface State {
  error?: Error;
}

/**
 * Keeps a render error from blanking the whole window: shows the message and
 * lets the user retry or reload instead.
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  override state: State = {};

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(
      "[Renderer] Uncaught render error",
      error,
      info.componentStack,
    );
  }

  override render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="error-boundary" role="alert">
        <h1>TSUNAMI 界面出错 / Something went wrong</h1>
        <pre>{error.message}</pre>
        <div className="error-boundary-actions">
          <button
            type="button"
            onClick={() => this.setState({ error: undefined })}
          >
            重试 / Retry
          </button>
          <button type="button" onClick={() => window.location.reload()}>
            重新加载 / Reload
          </button>
        </div>
      </div>
    );
  }
}
