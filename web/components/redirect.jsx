'use client';

import { useEffect } from 'react';

/** Old v1 routes (/app/office/, /app/console/) now live in the one-page app under a #/view. */
export default function Redirect({ to }) {
  useEffect(() => {
    window.location.replace(to);
  }, [to]);
  return <div className="auth-shell"><div className="scene-loading page-loading"><b>Moving you to the new office</b><small><a className="auth-switch" href={to}>Continue</a></small></div></div>;
}
