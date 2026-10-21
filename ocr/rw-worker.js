// Leitet die Sprachdatei auf einen von der Plattform ausgelieferten Dateinamen um.
const origFetch = self.fetch.bind(self);
self.fetch = (url, opts) => {
  const u = String(url && url.url ? url.url : url);
  if (/deu\.traineddata\.gz$/.test(u)) return origFetch(u.replace(/deu\.traineddata\.gz$/, 'deu-traineddata.gz.wasm'), opts);
  return origFetch(url, opts);
};
importScripts('worker.min.js');
