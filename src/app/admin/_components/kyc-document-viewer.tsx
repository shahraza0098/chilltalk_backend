'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState } from 'react';
import { DOCUMENT_LOAD_MESSAGES, isLinkExpired, loadKycDocument, type DocumentLoadFailure } from '../_lib/kyc-document-loader';
import { Icon } from './icons';

type ViewerState = { kind: 'idle' } | { kind: 'loading' } | { kind: 'ready'; objectUrl: string } | { kind: 'error'; reason: DocumentLoadFailure };

/**
 * Opens one KYC document in a modal, only when the administrator asks to. The file is fetched from
 * its signed link without caching (see `loadKycDocument`) and shown from memory; closing the viewer
 * releases it. There is no download button, and the signed link is never rendered as a link.
 */
export function KycDocumentViewer({ title, mimeType, link, expiresAt }: { title: string; mimeType: string; link: string; expiresAt: string | null }) {
  const router = useRouter();
  const ids = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const objectUrlRef = useRef<string | null>(null);
  const requestRef = useRef(0);
  const [state, setState] = useState<ViewerState>({ kind: 'idle' });

  function release() {
    if (objectUrlRef.current !== null) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }
  }

  // Free the document if the page goes away while it is open.
  useEffect(() => release, []);

  async function open() {
    dialogRef.current?.showModal();
    const request = ++requestRef.current;
    if (isLinkExpired(expiresAt)) {
      setState({ kind: 'error', reason: 'EXPIRED' });
      return;
    }
    setState({ kind: 'loading' });
    const result = await loadKycDocument(link, mimeType);
    // Closed or reopened while loading: drop this result.
    if (request !== requestRef.current) return;
    if (!result.ok) {
      setState({ kind: 'error', reason: result.reason });
      return;
    }
    release();
    objectUrlRef.current = URL.createObjectURL(result.blob);
    setState({ kind: 'ready', objectUrl: objectUrlRef.current });
  }

  function handleClose() {
    requestRef.current++;
    release();
    setState({ kind: 'idle' });
  }

  return (
    <>
      <button
        type="button"
        onClick={open}
        className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-sm font-medium text-zinc-800 shadow-xs transition hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800"
      >
        View<span className="sr-only"> {title}</span>
      </button>

      <dialog
        ref={dialogRef}
        onClose={handleClose}
        aria-labelledby={`${ids}-title`}
        className="m-auto h-[min(90dvh,56rem)] w-[min(calc(100%-2rem),64rem)] max-w-none overflow-hidden rounded-2xl border border-zinc-200 bg-white p-0 text-zinc-900 shadow-2xl dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
      >
        <div className="flex h-full flex-col">
          <header className="flex items-center gap-3 border-b border-zinc-200 px-5 py-3 dark:border-zinc-800">
            <h2 id={`${ids}-title`} className="min-w-0 flex-1 truncate text-sm font-semibold">
              {title}
            </h2>
            <span className="hidden text-xs text-zinc-500 sm:inline">Confidential. Not saved to this device.</span>
            <button type="button" onClick={() => dialogRef.current?.close()} className="rounded-lg p-2 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800" aria-label="Close document">
              <Icon name="close" />
            </button>
          </header>

          {/* data-sensitive: identity documents; blurred by screenshot tooling. */}
          <div data-sensitive className="flex min-h-0 flex-1 items-center justify-center bg-zinc-100 dark:bg-zinc-950">
            {state.kind === 'loading' || state.kind === 'idle' ? (
              <span role="status" aria-label="Loading document" className="size-6 animate-spin rounded-full border-2 border-zinc-300 border-t-zinc-600 dark:border-zinc-700 dark:border-t-zinc-300" />
            ) : state.kind === 'error' ? (
              <div role="alert" className="max-w-sm p-6 text-center text-sm">
                <p className="font-medium">The document could not be shown</p>
                <p className="mt-1 text-zinc-600 dark:text-zinc-400">{DOCUMENT_LOAD_MESSAGES[state.reason]}</p>
                {state.reason === 'EXPIRED' || state.reason === 'INVALID_LINK' ? (
                  <button
                    type="button"
                    onClick={() => {
                      dialogRef.current?.close();
                      router.refresh();
                    }}
                    className="mt-4 inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-indigo-500"
                  >
                    <Icon name="refresh" /> Reload links
                  </button>
                ) : null}
              </div>
            ) : mimeType === 'application/pdf' ? (
              <iframe src={state.objectUrl} title={title} className="h-full w-full border-0 bg-white" />
            ) : (
              // A blob URL from memory: next/image cannot optimize it, and must not cache it.
              // eslint-disable-next-line @next/next/no-img-element
              <img src={state.objectUrl} alt={title} draggable={false} className="max-h-full max-w-full object-contain" />
            )}
          </div>
        </div>
      </dialog>
    </>
  );
}
