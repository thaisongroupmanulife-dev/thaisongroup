import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = {
    hasError: false,
    message: '',
  };

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      message: error?.message || 'Đã xảy ra lỗi không mong muốn.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Application ErrorBoundary caught error:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="fixed inset-0 grid place-items-center bg-[#04301f] p-4 text-[#f4f1e6]">
          <div className="w-full max-w-md rounded-xl border border-[#e0b255] bg-[#063b27] p-6 shadow-2xl">
            <h1 className="mb-2 text-lg font-bold text-[#f0d69a]">Đã xảy ra lỗi hệ thống</h1>
            <p className="mb-4 text-sm leading-relaxed text-[#d6e4dd]">
              Ứng dụng gặp sự cố tạm thời. Vui lòng tải lại trang để tiếp tục.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="cursor-pointer rounded-md bg-[#e0b255] px-4 py-2 text-sm font-bold text-[#08301f] hover:brightness-105"
            >
              Tải lại trang
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
