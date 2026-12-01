'use client';

import NextError from 'next/error';
import {useEffect} from 'react';

export default function GlobalError({error}: {error: Error & {digest?: string}}) {
  useEffect(() => {
    // ponytail: browser console only; nothing reports client errors. A
    // beacon to the backend would also need window error/unhandledrejection
    // listeners: this boundary sees only render errors reaching the root.
    console.error(error);
  }, [error]);

  return (
    <html>
      <body>
        {/* `NextError` is the default Next.js error page component. Its type
        definition requires a `statusCode` prop. However, since the App Router
        does not expose status codes for errors, we simply pass 0 to render a
        generic error message. */}
        <NextError statusCode={0} />
      </body>
    </html>
  );
}
