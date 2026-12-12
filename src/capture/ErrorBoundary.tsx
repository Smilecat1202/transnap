import { Component, type ErrorInfo, type ReactNode } from "react";

interface Props {
  children: ReactNode;
  /** Rendered in place of the children when a render error is caught. */
  fallback?: (error: Error) => ReactNode;
}

interface State {
  error: Error | null;
}

/**
 * Catches render/lifecycle errors below it so a fault in the annotator shows a
 * visible message instead of unmounting the whole capture tree (which reads to
 * the user as the frozen frame "disappearing").
 */
export default class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Capture error boundary:", error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (this.props.fallback) return this.props.fallback(error);
    return (
      <div className="capture-error" role="alert">
        <strong>标注组件出错</strong>
        <span>{error.message}</span>
      </div>
    );
  }
}
