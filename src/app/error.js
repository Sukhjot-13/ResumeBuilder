"use client";

import { useEffect } from "react";
import Link from "next/link";

function reportBoundaryError(error) {
  console.error("Unhandled route error:", error);
  try {
    window.__managerClientLogger?.error("react_error_boundary", {
      error:
        error instanceof Error
          ? { name: error.name, message: error.message, stack: error.stack }
          : { message: String(error) },
      digest: error?.digest,
    });
  } catch {
    // Observability must never interrupt error recovery UI
  }
}

export default function GlobalError({ error, reset }) {
  useEffect(() => {
    reportBoundaryError(error);
  }, [error]);

  return (
    <div className="min-h-[70vh] flex items-center justify-center px-6 py-16">
      <div className="glass-card max-w-md w-full rounded-2xl border border-white/[0.08] p-8 text-center">
        <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-rose-500/10 border border-rose-500/25 text-xs font-semibold text-rose-300 mb-4">
          Something went wrong
        </div>
        <h1 className="text-2xl font-bold text-white tracking-tight mb-2">
          Unexpected Error
        </h1>
        <p className="text-sm text-slate-400 leading-relaxed mb-6">
          An unexpected error interrupted this page. Your saved resumes and profile data are safe.
        </p>
        {error?.digest && (
          <p className="text-xs font-mono text-slate-500 mb-6">
            Reference: {error.digest}
          </p>
        )}
        <div className="flex flex-col sm:flex-row gap-3 justify-center">
          <button
            type="button"
            onClick={() => reset()}
            className="btn-primary px-5 py-2.5 rounded-xl text-xs font-semibold cursor-pointer"
          >
            Try Again
          </button>
          <Link
            href="/dashboard"
            className="btn-secondary px-5 py-2.5 rounded-xl text-xs font-semibold"
          >
            Back to Dashboard
          </Link>
        </div>
      </div>
    </div>
  );
}
