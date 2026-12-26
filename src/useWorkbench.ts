import { useCallback, useEffect, useRef, useState } from "react";
import type { Query } from "./engine/query";
import type { Statement } from "./engine/statements";
import { LIMITS } from "./engine/table";
import { formatBytes } from "./format";
import type { Answer, Dataset, Progress, Reply, Request, Verdict } from "./worker";

type Loading = Progress & { name: string };
type Pending = { resolve: (value: never) => void; reject: (error: Error) => void };

/**
 * One worker per dataset. A new file gets a new worker, and the open dataset is only replaced once
 * that worker succeeds. So cancel is `terminate()`: it stops even a busy worker at once, frees its
 * memory, and leaves the current dataset as it was.
 */
export function useWorkbench() {
  const [dataset, setDataset] = useState<Dataset | null>(null);
  const [loading, setLoading] = useState<Loading | null>(null);
  const [error, setError] = useState<string | null>(null);
  const active = useRef<Worker | null>(null);
  const incoming = useRef<Worker | null>(null);
  const pending = useRef(new Map<number, Pending>());
  const nextId = useRef(0);

  const cancel = useCallback(() => {
    incoming.current?.terminate();
    incoming.current = null;
    setLoading(null);
  }, []);

  const open = useCallback(
    (file: File | null) => {
      cancel();
      setError(null);
      if (file && file.size > LIMITS.bytes) {
        setError(`${file.name} is ${formatBytes(file.size)}. The limit is ${formatBytes(LIMITS.bytes)}. Split the file or export fewer columns.`);
        return;
      }
      const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
      const name = file?.name ?? "the sample";
      const fail = (message: string) => {
        if (active.current === worker) return setError("The analysis stopped unexpectedly. Open the file again.");
        if (incoming.current !== worker) return;
        cancel();
        setError(`Could not open ${name}. ${message}`);
      };
      incoming.current = worker;
      setLoading({ name, step: "Starting", share: null, rows: 0 });
      worker.onerror = () => fail("The reader stopped unexpectedly. The file may be too large for this device.");
      worker.onmessage = ({ data }: MessageEvent<Reply>) => {
        if (data.type === "progress") setLoading({ name, ...data.progress });
        else if (data.type === "failed") fail(data.message);
        else if (data.type === "opened") {
          active.current?.terminate();
          pending.current.clear();
          active.current = worker;
          incoming.current = null;
          setDataset(data.dataset);
          setLoading(null);
        } else {
          const waiting = pending.current.get(data.id);
          pending.current.delete(data.id);
          if (data.type === "answer") waiting?.resolve(data.value as never);
          else waiting?.reject(new Error(data.message));
        }
      };
      worker.postMessage({ type: "open", file } satisfies Request);
    },
    [cancel],
  );

  useEffect(() => {
    open(null);
    return () => {
      incoming.current?.terminate();
      active.current?.terminate();
    };
  }, [open]);

  const ask = useCallback(<T,>(request: { type: "query"; query: Query } | { type: "verify"; statements: Statement[] }) => {
    const id = nextId.current++;
    return new Promise<T>((resolve, reject) => {
      pending.current.set(id, { resolve, reject });
      active.current?.postMessage({ ...request, id } satisfies Request);
    });
  }, []);
  const runQuery = useCallback((query: Query) => ask<Answer>({ type: "query", query }), [ask]);
  const verify = useCallback((statements: Statement[]) => ask<Verdict>({ type: "verify", statements }), [ask]);

  return { dataset, loading, error, open, cancel, runQuery, verify, dismissError: () => setError(null) };
}
