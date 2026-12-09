'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle } from 'lucide-react';

type Item = { id: string };
export type ToolData = {
  after?: string | null;
  name?: string;
  canReply?: boolean;
  expiresAt?: number | null;
} & Record<string, unknown>;

export type StagedUploadItem = {
  key: string;
  name: string;
  type: string;
  size: number;
  claim: string;
};

export const DIRECT_UPLOAD_THRESHOLD = 3.5 * 1024 * 1024;

export class ToolError extends Error {
  constructor(
    message: string,
    public status = 0,
    public uncertain = false
  ) {
    super(message);
  }
}

export const displayDate = (value?: string | number | null) =>
  value
    ? new Date(value).toLocaleString('vi-VN', {
        timeZone: 'Asia/Ho_Chi_Minh',
        hour: '2-digit',
        minute: '2-digit',
        day: '2-digit',
        month: '2-digit',
      })
    : '';

export async function toolRequest(url: string, options: RequestInit = {}) {
  let response: Response, data: ToolData;
  try {
    response = await fetch(url, { cache: 'no-store', ...options });
    data = (await response.json()) as ToolData;
  } catch (e) {
    if (e instanceof Error && e.name === 'AbortError') throw e;
    throw new ToolError(
      options.method === 'POST'
        ? 'Chưa xác nhận được kết quả. Kiểm tra trực tiếp trên Facebook trước khi gửi lại.'
        : 'Chưa tải được dữ liệu. Kiểm tra kết nối rồi thử lại.',
      0,
      options.method === 'POST'
    );
  }
  if (!response.ok) {
    throw new ToolError(
      typeof data.error === 'string' ? data.error : 'Chưa thực hiện được tác vụ.',
      response.status,
      !!data.uncertain
    );
  }
  return data as ToolData;
}

export async function putPresignedBlob(
  url: string,
  body: Blob,
  contentType?: string,
  signal?: AbortSignal
) {
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'PUT',
      body,
      headers: contentType ? { 'content-type': contentType } : undefined,
      signal,
    });
  } catch (e) {
    if (e instanceof Error && e.name === 'AbortError') throw e;
    throw new ToolError(
      'Chưa tải được tệp lên kho lưu trữ trực tiếp. Kiểm tra kết nối và cấu hình CORS của Cloud Storage for Firebase.'
    );
  }
  if (!response.ok) {
    throw new ToolError(
      `Kho lưu trữ từ chối tệp (HTTP ${response.status}). Kiểm tra cấu hình Cloud Storage for Firebase.`
    );
  }
}

export async function putResumableChunk(
  url: string,
  chunk: Blob,
  options: {
    start: number;
    end: number;
    total: number;
    contentType?: string;
    signal?: AbortSignal;
  }
) {
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'PUT',
      body: chunk,
      headers: {
        ...(options.contentType ? { 'content-type': options.contentType } : {}),
        'content-range': `bytes ${options.start}-${options.end - 1}/${options.total}`,
      },
      signal: options.signal,
    });
  } catch (e) {
    if (e instanceof Error && e.name === 'AbortError') throw e;
    throw new ToolError(
      'Chưa tải được phần video lên Cloud Storage for Firebase. Kiểm tra kết nối và cấu hình CORS.'
    );
  }
  if (response.status !== 308 && !response.ok) {
    throw new ToolError(
      `Cloud Storage từ chối phần video (HTTP ${response.status}). Kiểm tra cấu hình CORS và quyền tải lên.`
    );
  }
}

export async function stagePageFiles(
  pageId: string,
  scope: 'draft' | 'publish' | 'message',
  files: File[],
  signal?: AbortSignal
): Promise<StagedUploadItem[] | null> {
  if (!files.length) return null;
  const total = files.reduce((sum, file) => sum + file.size, 0);
  if (total <= DIRECT_UPLOAD_THRESHOLD) return null;

  const presigned = (await toolRequest('/api/page-tools', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    signal,
    body: JSON.stringify({
      action: 'presign-upload',
      pageId,
      scope,
      files: files.map((f) => ({ name: f.name, type: f.type, size: f.size })),
    }),
  })) as {
    directUpload?: boolean;
    uploads?: Array<StagedUploadItem & { url: string }>;
  };

  if (!presigned.directUpload || !presigned.uploads?.length) {
    return null;
  }

  for (let i = 0; i < files.length; i++) {
    const target = presigned.uploads[i];
    await putPresignedBlob(target.url, files[i], target.type, signal);
  }

  return presigned.uploads.map(({ key, name, type, size, claim }) => ({
    key,
    name,
    type,
    size,
    claim,
  }));
}

export function useToolList<T extends Item>(
  query: string,
  collection: string,
  enabled: boolean,
  onAccessChange: () => void,
  poll = false
) {
  const [items, setItems] = useState<T[]>([]),
    [meta, setMeta] = useState<ToolData>({}),
    [loading, setLoading] = useState(false),
    [error, setError] = useState('');
  const active = useRef<AbortController | null>(null),
    paused = useRef(false);
  const load = useCallback(
    async (after = '', merge = false, quiet = false) => {
      if (!enabled || active.current) return;
      const controller = new AbortController();
      active.current = controller;
      if (!quiet) setLoading(true);
      try {
        const data = await toolRequest(
          `/api/page-tools?${query}${after ? `&after=${encodeURIComponent(after)}` : ''}`,
          { signal: controller.signal }
        );
        if (controller.signal.aborted) return;
        const rows = data[collection] as T[];
        if (!Array.isArray(rows)) throw new Error('Danh sách trả về chưa hợp lệ.');
        setItems((old) =>
          merge
            ? [...new Map([...old, ...rows].map((item) => [item.id, item])).values()]
            : rows
        );
        setMeta((old) =>
          after
            ? { ...old, after: data.after }
            : {
                ...data,
                [collection]: undefined,
                after: quiet ? (old.after ?? data.after) : data.after,
              }
        );
        setError('');
        paused.current = false;
      } catch (e) {
        if (controller.signal.aborted) return;
        setError(e instanceof Error ? e.message : 'Chưa tải được dữ liệu.');
        paused.current = true;
        if (e instanceof ToolError && [401, 403, 428].includes(e.status)) {
          setItems([]);
          setMeta({});
          onAccessChange();
        }
      } finally {
        if (active.current === controller) active.current = null;
        if (!controller.signal.aborted) setLoading(false);
      }
    },
    [query, collection, enabled, onAccessChange]
  );
  useEffect(() => {
    let mounted = true;
    queueMicrotask(() => {
      if (mounted) void load();
    });
    const refresh = () => {
      if (document.visibilityState === 'visible' && !paused.current) {
        void load('', true, true);
      }
    };
    const changed = (event: Event) => {
      if (query.includes(`pageId=${(event as CustomEvent<string>).detail}&`)) {
        refresh();
      }
    };
    const interval = poll ? setInterval(refresh, 30000) : null;
    if (poll) {
      window.addEventListener('pagehub:inbox', changed);
      document.addEventListener('visibilitychange', refresh);
    }
    return () => {
      mounted = false;
      active.current?.abort();
      active.current = null;
      if (interval) clearInterval(interval);
      window.removeEventListener('pagehub:inbox', changed);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [load, poll, query]);
  return { items, meta, loading, error, load };
}

export function useOutbound(
  pageId: string,
  action: 'publish' | 'message',
  onAccessChange: () => void
) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [uncertain, setUncertain] = useState(false);
  const requestId = useRef<string | null>(null),
    sending = useRef(false);
  function reset() {
    requestId.current = null;
    setUncertain(false);
    setError('');
  }
  async function send(values: {
    text: string;
    photos?: File[];
    attachment?: File | null;
    conversationId?: string;
    scheduledAt?: number | null;
    draftId?: string;
    revision?: number;
  }) {
    if (sending.current || uncertain) return null;
    sending.current = true;
    setBusy(true);
    setError('');
    requestId.current ||= crypto.randomUUID();
    try {
      const files =
        action === 'publish'
          ? values.photos || []
          : values.attachment
            ? [values.attachment]
            : [];
      const staged = await stagePageFiles(pageId, action, files);

      let result: ToolData;
      if (staged) {
        result = await toolRequest('/api/page-tools', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            pageId,
            action,
            requestId: requestId.current,
            text: values.text,
            ...(action === 'publish' ? { stagedPhotos: staged } : { stagedAttachment: staged[0] }),
            ...(values.scheduledAt ? { scheduledAt: values.scheduledAt } : {}),
            ...(values.draftId
              ? { draftId: values.draftId, revision: values.revision }
              : {}),
            ...(values.conversationId ? { conversationId: values.conversationId } : {}),
          }),
        });
      } else {
        const body = new FormData();
        body.set('pageId', pageId);
        body.set('action', action);
        body.set('requestId', requestId.current);
        body.set('text', values.text);
        for (const photo of values.photos || []) body.append('photos', photo);
        if (values.attachment) body.set('attachment', values.attachment);
        if (values.scheduledAt) body.set('scheduledAt', String(values.scheduledAt));
        if (values.draftId) {
          body.set('draftId', values.draftId);
          body.set('revision', String(values.revision));
        }
        if (values.conversationId) body.set('conversationId', values.conversationId);
        result = await toolRequest('/api/page-tools', { method: 'POST', body });
      }
      requestId.current = null;
      return result;
    } catch (e) {
      const unknown = e instanceof ToolError && e.uncertain;
      setUncertain(unknown);
      setError(e instanceof Error ? e.message : 'Chưa thực hiện được tác vụ.');
      if (!unknown) requestId.current = null;
      if (e instanceof ToolError && [401, 403, 428].includes(e.status)) {
        onAccessChange();
      }
      return null;
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  return { busy, error, uncertain, send, reset };
}

export function ErrorNote({ message }: { message: string }) {
  return message ? (
    <div className="notice error" role="alert">
      <AlertCircle size={17} />
      <span>{message}</span>
    </div>
  ) : null;
}
