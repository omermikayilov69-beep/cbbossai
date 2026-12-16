import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    message: '',
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    let readable = error.message || 'An unexpected application error occurred.';
    try {
      const parsed = JSON.parse(readable) as { error?: string; operationType?: string };
      if (parsed && typeof parsed.error === 'string') {
        readable = parsed.error;
      }
    } catch {
      // Plain error message
    }
    return {
      hasError: true,
      message: readable,
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('CBBOSS AI ErrorBoundary caught error:', error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="cbboss-stage text-neutral-100">
          <div className="cbboss-frame">
            <div className="cbboss-core flex flex-col items-center justify-center p-6 text-center">
              <div className="glass-surface max-w-md rounded-2xl p-6 space-y-4">
                <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl border border-white/20 bg-white/[0.06]">
                  <AlertTriangle className="h-5 w-5 text-white" />
                </div>
                <div className="space-y-1.5">
                  <h1 className="text-lg font-semibold text-white">Something went wrong</h1>
                  <p className="text-xs leading-relaxed text-neutral-400">{this.state.message}</p>
                </div>
                <button
                  type="button"
                  onClick={() => window.location.reload()}
                  className="btn-primary-silver inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold whitespace-nowrap"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>Reload CBBOSS AI</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
