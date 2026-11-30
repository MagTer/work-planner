import { useQuery } from '@tanstack/react-query';
import { metaResponseSchema, type MetaResponse } from '../shared/index.js';

async function fetchMeta(): Promise<MetaResponse> {
  const response = await fetch('/api/meta');
  if (!response.ok) {
    throw new Error(`Failed to fetch /api/meta (${response.status})`);
  }
  const data: unknown = await response.json();
  return metaResponseSchema.parse(data);
}

export function App() {
  const { data, isLoading, isError } = useQuery({
    queryKey: ['meta'],
    queryFn: fetchMeta,
  });

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-4">
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-slate-900">
              Work Planner
            </h1>
            <p className="text-sm text-slate-500">
              Annual wheel and operational collision timeline
            </p>
          </div>
          <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-medium text-slate-700">
            {isLoading
              ? 'Connecting…'
              : isError
                ? 'API offline'
                : `${data?.name ?? 'work-planner'} v${data?.version ?? '0.0.1'}`}
          </span>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-6 py-10">
        <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs">
          <h2 className="text-base font-medium text-slate-900">
            Workspace scaffold ready
          </h2>
          <p className="mt-2 text-sm text-slate-600">
            Core TypeScript, Fastify, Drizzle, Vite, Tailwind CSS, and Vitest
            baseline is in place.
          </p>
        </section>
      </main>
    </div>
  );
}
