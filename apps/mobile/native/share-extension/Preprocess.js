// Safari runs this on the shared page, so a page arrives with its title and the selected text.
var Preprocess = function () {};
Preprocess.prototype = {
  run: function (parameters) {
    parameters.completionFunction({
      title: document.title,
      url: document.URL,
      selection: window.getSelection ? String(window.getSelection()) : "",
    });
  },
};
var ExtensionPreprocessingJS = new Preprocess();
