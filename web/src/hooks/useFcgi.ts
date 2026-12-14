import { useCallback } from 'react';
import { useAuth } from '../context/AuthContext.tsx';

/** Size of each part of a chunked upload. */
export const UPLOAD_CHUNK_BYTES = 1024 * 1024;

export function useFcgi() {
  const { session, logout } = useAuth();

  const withSession = useCallback(
    (endpoint: string): string => {
      const separator = endpoint.includes('?') ? '&' : '?';
      return session
        ? `${endpoint}${separator}session=${encodeURIComponent(session)}`
        : endpoint;
    },
    [session]
  );

  const handleResponse = useCallback(
    async <T,>(response: Response): Promise<T> => {
      if (response.status === 401) {
        logout();
        throw new Error('Sessão expirada ou não autorizada');
      }

      if (!response.ok) {
        const text = await response.text();
        let errorMsg = `Requisição falhou com status ${response.status}`;
        try {
          const json = JSON.parse(text);
          if (json['error-description'] || json.error || json.message) {
            errorMsg = json['error-description'] || json.error || json.message;
          }
        } catch {
          // ignore json parse error
        }
        throw new Error(errorMsg);
      }

      const text = await response.text();
      return (text ? JSON.parse(text) : {}) as T;
    },
    [logout]
  );

  const fcgiFetch = useCallback(
    async <T = unknown>(endpoint: string, options: RequestInit = {}): Promise<T> => {
      const authenticatedUrl = withSession(endpoint);

      const headers = {
        'Content-Type': 'application/json',
        ...options.headers,
      };

      const response = await fetch(authenticatedUrl, {
        ...options,
        headers,
      });

      return handleResponse<T>(response);
    },
    [withSession, handleResponse]
  );

  /**
   * POST a `FormData` body without forcing a JSON `Content-Type` — the
   * browser sets the multipart boundary itself when no `Content-Type` header
   * is supplied.
   */
  const fcgiUpload = useCallback(
    async <T = unknown>(endpoint: string, body: FormData): Promise<T> => {
      const authenticatedUrl = withSession(endpoint);

      const response = await fetch(authenticatedUrl, {
        method: 'POST',
        body,
      });

      return handleResponse<T>(response);
    },
    [withSession, handleResponse]
  );

  /** POST raw bytes (`application/octet-stream`), as the binary `.fcgi` endpoints expect. */
  const fcgiBinary = useCallback(
    async <T = unknown>(endpoint: string, body: Blob, signal?: AbortSignal): Promise<T> => {
      const response = await fetch(withSession(endpoint), {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body,
        signal,
      });
      return handleResponse<T>(response);
    },
    [withSession, handleResponse]
  );

  /**
   * Upload a file in sequential `?current=&total=` chunks (the API accepts up to 2 MB per
   * request; 1 MiB is used to stay under the current body limit).
   */
  const fcgiUploadChunks = useCallback(
    async (
      endpoint: string,
      file: Blob,
      options: { onProgress?: (current: number, total: number) => void; signal?: AbortSignal } = {}
    ): Promise<void> => {
      const total = Math.max(1, Math.ceil(file.size / UPLOAD_CHUNK_BYTES));
      const separator = endpoint.includes('?') ? '&' : '?';
      for (let current = 1; current <= total; current += 1) {
        const chunk = file.slice((current - 1) * UPLOAD_CHUNK_BYTES, current * UPLOAD_CHUNK_BYTES);
        options.onProgress?.(current, total);
        await fcgiBinary(`${endpoint}${separator}current=${current}&total=${total}`, chunk, options.signal);
      }
    },
    [fcgiBinary]
  );

  /** `true` when the endpoint answers 2xx (the body is not read). */
  const fcgiExists = useCallback(
    async (endpoint: string, options: RequestInit = {}): Promise<boolean> => {
      const response = await fetch(withSession(endpoint), options);
      if (response.status === 401) {
        logout();
        throw new Error('Sessão expirada ou não autorizada');
      }
      return response.ok;
    },
    [withSession, logout]
  );

  /** POST and return the response body as a `Blob` (downloads). */
  const fcgiBlob = useCallback(
    async (endpoint: string, body = '{}'): Promise<Blob> => {
      const response = await fetch(withSession(endpoint), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
      });
      if (!response.ok) {
        await handleResponse(response);
      }
      return response.blob();
    },
    [withSession, handleResponse]
  );

  return { fcgiFetch, fcgiUpload, fcgiBinary, fcgiUploadChunks, fcgiExists, fcgiBlob };
}
