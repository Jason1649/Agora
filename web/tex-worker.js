// Trial run off the main thread, so a slow formula can be abandoned.
importScripts("/katex/katex.min.js", "/tex.js");
onmessage = ({ data }) => {
  try {
    katex.renderToString(data.tex, AgoraTex.options(data.display));
    postMessage(true);
  } catch {
    postMessage(false);
  }
};
postMessage("ready");
