// Keep-alive timer for the Supabase Realtime connection (the same code as the library's built-in worker).
addEventListener('message', (e) => {
  if (e.data.event === 'start') {
    setInterval(() => postMessage({ event: 'keepAlive' }), e.data.interval);
  }
});
