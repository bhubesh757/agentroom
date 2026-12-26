// Stand-in for next/dynamic in the standalone bundle: React.lazy + Suspense, same call shape.
import { Suspense, lazy } from 'react';

export default function dynamic(loader, opts = {}) {
  const Lazy = lazy(async () => {
    const mod = await loader();
    return { default: mod.default ?? mod };
  });
  const Loading = opts.loading ?? (() => null);
  return function Dynamic(props) {
    return <Suspense fallback={<Loading />}><Lazy {...props} /></Suspense>;
  };
}
