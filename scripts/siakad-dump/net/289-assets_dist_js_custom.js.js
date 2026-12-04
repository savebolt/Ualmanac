var upn = {};

(function ($) {
  var csrfName = $('meta[name="csrf-token-name"]').attr("content");
  var csrfValue = $('meta[name="csrf-token-value"]').attr("content");

  if (!csrfName || !csrfValue) {
    return;
  }

  $(document).on("submit", "form", function () {
    var form = $(this);
    if ((form.attr("method") || "GET").toUpperCase() !== "POST") {
      return;
    }
    if (!form.find('input[name="' + csrfName + '"]').length) {
      $("<input>", { type: "hidden", name: csrfName, value: csrfValue }).appendTo(form);
    }
  });

  $.ajaxPrefilter(function (options) {
    if ((options.type || "GET").toUpperCase() !== "POST") {
      return;
    }

    var target = document.createElement("a");
    target.href = options.url || window.location.href;
    if (target.host && target.host !== window.location.host) {
      return;
    }

    if (window.FormData && options.data instanceof window.FormData) {
      options.data.append(csrfName, csrfValue);
    } else if (typeof options.data === "string") {
      if (options.data.indexOf(encodeURIComponent(csrfName) + "=") === -1) {
        options.data += (options.data ? "&" : "") +
          encodeURIComponent(csrfName) + "=" + encodeURIComponent(csrfValue);
      }
    } else {
      options.data = options.data || {};
      options.data[csrfName] = csrfValue;
    }
  });
})(jQuery);

jQuery(function ($) {
  upn.addMessage = function (status, message, callback, options) {
    var defaults = {
        clear: true,
        ref: "#cboxLoadedContent",
        method: "prepend",
        timeout: false,
      },
      opt;

    // extend options
    opt = $.isPlainObject(options) ? $.extend(defaults, options) : defaults;

    // clear old notifications
    opt.clear && upn.clearMessage();
    var st = status == "error" ? "danger" : status;
    var fa = "";
    if (status == "success") fa = "fa-check";
    else if (status == "error") fa = "fa-ban";
    else fa = "fa-" + status;
    // display current notifications
    var templateMessage =
      '<div class="alert alert-' +
      st +
      ' alert-dismissable"><i class="fa ' +
      fa +
      '"></i><button type="button" class="close" data-dismiss="alert" aria-hidden="true">&times;</button>' +
      message +
      "</div>";
    $(opt.ref)[opt.method](templateMessage);

    if (opt.timeout) {
      setTimeout("upn.clearMessage()", opt.timeout);
    }
    // call callback
    $(window).one("notification-complete", function () {
      callback && callback();
    });

    return upn;
  };

  upn.clearMessage = function () {
    $(".alert .close").click();
    return upn;
  };
});

(function ($) {
  $.fn.serializefiles = function () {
    var obj = $(this);
    /* ADD FILE TO PARAM AJAX */
    var formData = new FormData();
    $.each($(obj).find("input[type='file']"), function (i, tag) {
      $.each($(tag)[0].files, function (i, file) {
        formData.append(tag.name, file);
      });
    });
    var params = $(obj).serializeArray();
    $.each(params, function (i, val) {
      formData.append(val.name, val.value);
    });
    return formData;
  };
  $.fn.serializeArrayToObject = function () {
    var obj = $(this);
    /* ADD FILE TO PARAM AJAX */
    var formData = $(obj).serializeArray(),
      data_obj = {};
    $.each(formData, function () {
      if (data_obj[this.name] !== undefined) {
        if (!data_obj[this.name].push) {
          data_obj[this.name] = [data_obj[this.name]];
        }
        data_obj[this.name].push(this.value || "");
      } else {
        data_obj[this.name] = this.value || "";
      }
    });
    return data_obj;
  };
})(jQuery);

$(document).ready(function () {
  $(".ajax-cbox").on("click", function (e) {
    e.preventDefault();
    if (!$(this).hasClass("disabled")) {
      var opt = {
        overlayClose: false,
        width: "98%",
        height: false,
        maxHeight: "100%",
        onComplete: function () {
          var $this = $(this);
          var defaults = {
              form: jQuery("form.cb"),
              addPostData: "",
              loading: jQuery("#cboxLoadingOverlay, #cboxLoadingGraphic"),
              btn_close: jQuery(
                "button[name=action], button[name=close],button#btn_cancel"
              ),
              btn_submit: jQuery("button[name=btnAction]"),
              cbox_resize: true,
              action_close: function () {
                $.colorbox.close();
              },
              loadFormPlugins: false,
              callback: false,
              callbackCreate: false,
              callbackEdit: false,
              isTab: false,
              noty: false,
              multipart_form: false,
              outputJasper: false,
            },
            opt;
          var options = {};
          // extend options
          opt = $.isPlainObject(options)
            ? $.extend(defaults, options)
            : defaults;
          var callback = false;

          opt.btn_close.on("click", function (e) {
            e.preventDefault();
            opt.action_close();
          });
          var post_data;
          var isformmultipart = opt.form.attr('enctype') === 'multipart/form-data';
          //load plugins
          opt.loadFormPlugins && opt.loadFormPlugins();

          opt.form.on("submit", function (e) {
            e.preventDefault();
            opt.loading.show();
            opt.form.parent().fadeOut(function () {
              var button;
              if (opt.btn_submit.attr("value") != undefined) {
                button = "&btnAction=" + opt.btn_submit.attr("value");
              }
              var opt_ajax = {};
              if (isformmultipart) {
                post_data = opt.form.serializefiles();
                //   opt.form.serializefiles() +
                //   opt.form.serialize() +
                //   button +
                //   opt.addPostData; 
                  opt_ajax = {async: false, cache: false, contentType: false, processData: false};
              } else {
                post_data = opt.form.serialize();
                // post_data = opt.form.serialize() + button + opt.addPostData;
              }
              $.ajax($.extend({
                type: "POST",
                url: opt.form.attr("action"),
                data: post_data, 
                success: function (data) {
                  callback = function () { 
                    if(data.redirect && data.redirect.length>0){
                        location.href = data.redirect; 
                    }else{
                        noty({
                            text: data.message,
                            type: data.success,
                            layout: 'bottomRight',
                            timeout:4000
                        });
                        $.colorbox.close();
                        opt.loading.hide();
                    } 
                  };
                  
                  if (data.status == "success") { 
                    callback();
                  } else { 
                    opt.form.parent().fadeIn(function () { 
                      upn.addMessage(data.status , data.message,false,{clear:true});
                      $this.colorbox.resize();
                    });
                    opt.loading.hide();
                  }
                  
                },
                dataType: "json",
              },opt_ajax));
            });
            return false;
          });
        },
      };

      var params = {};
      var elementAttributes = this.attributes;

      // Loop melalui atribut-atribut elemen
      for (var i = 0; i < elementAttributes.length; i++) {
        var attributeName = elementAttributes[i].name;
        if (attributeName.startsWith("data-cbox-")) {
          // Mengambil nama atribut tanpa awalan "data-cbox-"
          var shortAttributeName = attributeName.substring("data-cbox-".length);
          params[shortAttributeName] = elementAttributes[i].value;
        }
      }
      jQuery.extend(opt, params);
      return $(this).colorbox(opt);
    }
    return;
  });
});

(function ($) {
  "use strict";

  var reportBlobUrls = [];

  function reportTimestamp() {
    var now = new Date();
    var pad = function (value) {
      return value < 10 ? "0" + value : String(value);
    };

    return now.getFullYear() + "_" + pad(now.getMonth() + 1) + "_" +
      pad(now.getDate()) + "__" + pad(now.getHours()) + "_" +
      pad(now.getMinutes()) + "_" + pad(now.getSeconds());
  }

  function reportFilename(reportName) {
    var slug = String(reportName || "Laporan")
      .replace(/[^A-Za-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "");

    return (slug || "Laporan") + "-" + reportTimestamp() + ".pdf";
  }

  function prepareReportDocument(preview, reportName, isError, message, logoUrl, isWarning) {
    var previewDocument = preview.document;
    previewDocument.open();
    previewDocument.write("<!doctype html><html lang=\"id\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"></head><body></body></html>");
    previewDocument.close();
    var statusTitle = isWarning ? "Laporan belum dapat dicetak" : (isError ? "Laporan gagal dibuat" : "Menyiapkan laporan PDF");
    previewDocument.title = statusTitle + " - " + reportName;

    var style = previewDocument.createElement("style");
    style.textContent = [
      "html,body{height:100%;margin:0}",
      "body{display:flex;align-items:center;justify-content:center;padding:20px;box-sizing:border-box;",
      "background:linear-gradient(145deg,#f3f8f5 0%,#e3efe8 55%,#d7e8de 100%);",
      "color:#26352d;font-family:Arial,Helvetica,sans-serif}",
      ".report-loading-card{box-sizing:border-box;width:100%;max-width:470px;padding:34px 36px 30px;",
      "text-align:center;background:#fff;border:1px solid rgba(17,92,55,.12);border-radius:18px;",
      "box-shadow:0 20px 55px rgba(23,72,46,.16)}",
      ".report-loading-mark{display:flex;align-items:center;justify-content:center;width:72px;height:72px;",
      "margin:0 auto 18px;border-radius:50%;background:#edf7f1;color:#126b3e;font-size:34px;font-weight:700}",
      ".report-loading-logo{display:block;max-width:56px;max-height:60px;width:auto;height:auto;object-fit:contain}",
      ".report-loading-spinner{display:block;width:44px;height:44px;margin:0 auto 18px;border:5px solid #dcebe2;",
      "border-top-color:#168456;border-radius:50%;animation:report-spin .8s linear infinite}",
      ".report-loading-title{margin:0 0 8px;color:#126b3e;font-size:24px;font-weight:700}",
      ".report-loading-message{margin:0;color:#55665d;font-size:17px;line-height:1.55;font-weight:600}",
      ".report-loading-name{margin:18px 0 0;padding:10px 14px;background:#f3f8f5;border-radius:9px;",
      "color:#294b38;font-size:13px;font-weight:600;overflow-wrap:anywhere}",
      ".report-loading-note{margin:16px 0 0;color:#7a8981;font-size:12px}",
      ".report-failure-countdown{display:block;margin:8px 0 2px;color:#b4372c;font-size:38px;line-height:1;font-weight:800}",
      ".report-loading-card.is-error .report-loading-mark{background:#fff1ef;color:#c74335}",
      ".report-loading-card.is-error .report-loading-title{color:#b4372c}",
      ".report-loading-card.is-warning{border-color:#e2ba5a;background:#fffdf7}",
      ".report-loading-card.is-warning .report-loading-mark{background:#fff3ce;color:#9a6700}",
      ".report-loading-card.is-warning .report-loading-title{color:#8a5b00}",
      ".report-loading-card.is-warning .report-loading-message{color:#604b1f}",
      "@keyframes report-spin{to{transform:rotate(360deg)}}",
      "@media(max-width:520px){.report-loading-card{padding:28px 22px}.report-loading-title{font-size:21px}}"
    ].join("");
    previewDocument.head.appendChild(style);

    var card = previewDocument.createElement("main");
    card.className = "report-loading-card" + (isError ? (isWarning ? " is-warning" : " is-error") : "");

    var mark = previewDocument.createElement("div");
    mark.className = "report-loading-mark";
    if (!isError && logoUrl) {
      var logo = previewDocument.createElement("img");
      logo.className = "report-loading-logo";
      logo.src = logoUrl;
      logo.alt = "Logo UPN Veteran Jakarta";
      mark.appendChild(logo);
    } else {
      mark.textContent = isError ? "!" : "UPN";
    }
    card.appendChild(mark);

    if (!isError) {
      var spinner = previewDocument.createElement("span");
      spinner.className = "report-loading-spinner";
      spinner.setAttribute("aria-hidden", "true");
      card.appendChild(spinner);
    }

    var title = previewDocument.createElement("h1");
    title.className = "report-loading-title";
    title.textContent = statusTitle;
    card.appendChild(title);

    var description = previewDocument.createElement("p");
    description.className = "report-loading-message";
    description.textContent = message || "Data sedang diproses. Mohon tunggu hingga laporan ditampilkan.";
    card.appendChild(description);

    var name = previewDocument.createElement("p");
    name.className = "report-loading-name";
    name.textContent = reportName;
    card.appendChild(name);

    var note = previewDocument.createElement("p");
    note.className = "report-loading-note";
    note.textContent = isError ? "Jendela akan ditutup otomatis dalam 3 detik." : "Jangan tutup jendela ini selama proses berlangsung.";
    if (isError) {
      var countdown = previewDocument.createElement("strong");
      countdown.className = "report-failure-countdown";
      countdown.textContent = "3";
      note.textContent = "Jendela akan ditutup otomatis dalam ";
      note.appendChild(countdown);
      note.appendChild(previewDocument.createTextNode(" detik."));
    }
    card.appendChild(note);

    previewDocument.body.appendChild(card);
  }

  function closeFailedReportPreview(preview) {
    if (!preview || preview.closed) {
      return;
    }

    var remaining = 3;
    var updateCountdown = function () {
      if (!preview || preview.closed) {
        return false;
      }

      var countdown = preview.document.querySelector(".report-failure-countdown");
      if (countdown) {
        countdown.textContent = String(remaining);
      }
      return true;
    };

    updateCountdown();
    var countdownTimer = window.setInterval(function () {
      remaining -= 1;
      if (remaining < 1) {
        window.clearInterval(countdownTimer);
        if (preview && !preview.closed) {
          preview.close();
        }
        return;
      }
      updateCountdown();
    }, 1000);
  }

  function reportNotification(type, message) {
    if (typeof window.noty === "function") {
      window.noty({
        text: message,
        type: type,
        layout: "bottomRight",
        timeout: 5000
      });
    }
  }

  $(document).on("submit", "form.js-report-pdf", function (event) {
    if (typeof window.FormData === "undefined" ||
        typeof window.XMLHttpRequest === "undefined" ||
        typeof window.FileReader === "undefined" ||
        !window.URL || typeof window.URL.createObjectURL !== "function") {
      return;
    }

    event.preventDefault();

    var form = $(this);
    if (form.data("report-busy")) {
      return false;
    }

    var reportName = String(form.attr("data-report-name") || "Laporan");
    var reportLogo = String(form.attr("data-report-logo") || "");
    var filename = reportFilename(reportName);
    var targetName = "SiakadPdfPreview_" + new Date().getTime();
    var preview = window.open("", targetName);

    if (!preview) {
      reportNotification("warning", "Pop-up laporan diblokir. Izinkan pop-up lalu coba kembali.");
      return false;
    }

    prepareReportDocument(preview, reportName, false, null, reportLogo);
    try {
      preview.opener = null;
    } catch (ignore) {
    }

    form.data("report-busy", true);
    var button = form.find('button[type="submit"]').first();
    var originalButtonHtml = button.html();
    button.prop("disabled", true).html('<i class="fa fa-spinner fa-spin" aria-hidden="true"></i> SEDANG MENYIAPKAN...');

    var resetForm = function () {
      form.data("report-busy", false);
      button.prop("disabled", false).html(originalButtonHtml);
    };
    var fail = function (message, isWarning) {
      resetForm();
      if (preview && !preview.closed) {
        prepareReportDocument(preview, reportName, true, message, reportLogo, isWarning === true);
        closeFailedReportPreview(preview);
      }
      reportNotification(
        isWarning === true ? "warning" : "error",
        isWarning === true ? "Laporan belum dapat dicetak. Periksa keterangan pada jendela laporan." : message
      );
    };
    var showPdf = function (pdfBlob) {
      var pdfObject = pdfBlob;
      if (typeof window.File === "function") {
        try {
          pdfObject = new File([pdfBlob], filename, { type: "application/pdf" });
        } catch (ignore) {
          pdfObject = pdfBlob;
        }
      }
      var blobUrl = window.URL.createObjectURL(pdfObject);
      reportBlobUrls.push(blobUrl);
      resetForm();

      if (!preview || preview.closed) {
        window.URL.revokeObjectURL(blobUrl);
        fail("Jendela preview laporan sudah ditutup.");
        return;
      }

      preview.location.replace(blobUrl);
    };

    var request = new XMLHttpRequest();
    request.open((form.attr("method") || "POST").toUpperCase(), form.attr("action"), true);
    request.responseType = 'blob';
    request.timeout = 310000;
    request.setRequestHeader("Accept", "application/pdf");
    request.setRequestHeader("X-Requested-With", "XMLHttpRequest");
    request.onload = function () {
      var contentType = String(request.getResponseHeader("Content-Type") || "").toLowerCase();
      if (request.status !== 200 || contentType.indexOf("application/pdf") !== 0 || !request.response) {
        var fallbackMessage = "Laporan PDF gagal dibuat. Silakan coba kembali.";
        if (request.response && contentType.indexOf("text/plain") === 0) {
          var errorReader = new FileReader();
          errorReader.onload = function () {
            var responseMessage = String(errorReader.result || "")
              .replace(/\s+/g, " ")
              .trim()
              .slice(0, 500);
            fail(responseMessage || fallbackMessage, request.status === 422);
          };
          errorReader.onerror = function () {
            fail(fallbackMessage);
          };
          errorReader.readAsText(request.response, "UTF-8");
          return;
        }
        fail(fallbackMessage);
        return;
      }

      var signatureReader = new FileReader();
      signatureReader.onload = function () {
        var signature = new Uint8Array(signatureReader.result || new ArrayBuffer(0));
        if (signature.length !== 5 ||
            signature[0] !== 0x25 || signature[1] !== 0x50 ||
            signature[2] !== 0x44 || signature[3] !== 0x46 ||
            signature[4] !== 0x2d) {
          fail("Respons laporan bukan PDF yang valid.");
          return;
        }
        showPdf(request.response);
      };
      signatureReader.onerror = function () {
        fail("Respons laporan tidak dapat dibaca.");
      };
      signatureReader.readAsArrayBuffer(request.response.slice(0, 5));
    };
    request.onerror = function () {
      fail("Koneksi saat membuat laporan terputus. Silakan coba kembali.");
    };
    request.ontimeout = function () {
      fail("Pembuatan laporan melewati batas waktu. Silakan coba kembali.");
    };
    request.send(new FormData(form[0]));

    return false;
  });

  $(window).on("beforeunload", function () {
    $.each(reportBlobUrls, function (index, blobUrl) {
      window.URL.revokeObjectURL(blobUrl);
    });
    reportBlobUrls = [];
  });
})(jQuery);
