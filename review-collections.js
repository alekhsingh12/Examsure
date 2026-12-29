(function () {
  "use strict";

  var KEYS = {
    incorrect: "examsure_overall_incorrect_questions",
    marked: "examsure_overall_marked_questions"
  };

  var selections = {};
  var activeTab = "incorrect";
  var pendingReview = null;
  var navTimer = null;
  var rowTimer = null;
  var lastVisibilityState = null;
  var lastStreakSignature = "";
  var calViewYear = new Date().getFullYear();
  var calViewMonth = new Date().getMonth();
  var calSelectedDayKey = "";

  function readList(key) {
    var raw = localStorage.getItem(key);
    if (!raw) return [];
    try {
      var parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch (err) {
      console.error("Failed to read " + key + ":", err);
      return [];
    }
  }

  function writeList(key, items) {
    localStorage.setItem(key, JSON.stringify(items));
  }

  function normalize(value) {
    return String(value || "").replace(/\s+/g, " ").trim();
  }

  function escapeHtml(value) {
    return String(value || "").replace(/[&<>"']/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
    });
  }

  function getTemplates() {
    return readList("pdf_test_prep_templates");
  }

  function getAttemptsForCurrentUser() {
    var username = String(localStorage.getItem("pdf_test_prep_current_user") || "Guest User").toLowerCase();
    return readList("pdf_test_prep_attempts").filter(function (attempt) {
      return String(attempt.username || "").toLowerCase() === username;
    });
  }

  function findTemplate(item) {
    var templates = getTemplates();
    if (item.templateId) {
      var byId = templates.find(function (tpl) {
        return tpl.id === item.templateId;
      });
      if (byId) return byId;
    }
    return templates.find(function (tpl) {
      return tpl.title === item.sourceExam;
    }) || null;
  }

  function getCurrentExamTitle() {
    var heading = document.querySelector("h2");
    return heading ? heading.textContent.trim() : "";
  }

  function getCurrentQuestion() {
    var examTitle = getCurrentExamTitle();
    var template = getTemplates().find(function (tpl) {
      return tpl.title === examTitle;
    });
    if (!template || !Array.isArray(template.questions)) {
      return { examTitle: examTitle, template: template || null, questionText: "", templateQuestion: null };
    }

    var paragraphs = Array.from(document.querySelectorAll("p"));
    var matchedQuestion = null;

    for (var i = 0; i < template.questions.length; i++) {
      var q = template.questions[i];
      var expected = normalize(q.text);
      var visibleMatch = paragraphs.find(function (p) {
        return normalize(p.textContent) === expected && p.getClientRects().length > 0;
      });
      if (visibleMatch) {
        matchedQuestion = q;
        break;
      }
    }

    return {
      examTitle: examTitle,
      template: template,
      questionText: matchedQuestion ? matchedQuestion.text : "",
      templateQuestion: matchedQuestion
    };
  }

  function upsertQuestion(key, record) {
    var items = readList(key).filter(function (item) {
      return !(item.sourceExam === record.sourceExam && item.question === record.question);
    });
    items.unshift(record);
    writeList(key, items);
  }

  function removeQuestion(key, record) {
    writeList(key, readList(key).filter(function (item) {
      return !(item.sourceExam === record.sourceExam && item.question === record.question);
    }));
  }

  function buildRecord(current, selectedAnswer) {
    var q = current.templateQuestion;
    var index = q && current.template
      ? current.template.questions.findIndex(function (item) { return item.id === q.id; })
      : -1;

    return {
      id: q ? q.id : "",
      templateId: current.template ? current.template.id : "",
      questionIndex: index,
      sourceExam: current.examTitle,
      question: current.questionText,
      options: q ? q.options : [],
      correctAnswer: q ? q.correctAnswer : "",
      explanation: q ? q.explanation : "",
      selectedAnswer: selectedAnswer || "",
      addedAt: new Date().toISOString()
    };
  }

  function isExamInProgress() {
    var text = document.body.innerText.toLowerCase();
    if (text.indexOf("questions navigation") < 0) return false;
    return Array.from(document.querySelectorAll("button")).some(function (btn) {
      return normalize(btn.textContent).toLowerCase().indexOf("finish & grade exam") >= 0;
    });
  }

  function attachLatestAttemptIds(examTitle) {
    var attempts = getAttemptsForCurrentUser();
    [KEYS.incorrect, KEYS.marked].forEach(function (key) {
      var items = readList(key);
      var changed = false;

      items.forEach(function (item) {
        if (examTitle && item.sourceExam !== examTitle) return;
        var candidates = attempts.filter(function (attempt) {
          return attempt.testId === item.templateId || attempt.testTitle === item.sourceExam;
        });
        if (!candidates.length) return;

        var reversed = candidates.slice().reverse();
        var match = reversed.find(function (attempt) {
          return Array.isArray(attempt.answers) && attempt.answers.some(function (ans) {
            return ans.questionId === item.id;
          });
        }) || reversed[0];

        if (match && item.attemptId !== match.id) {
          item.attemptId = match.id;
          changed = true;
        }
      });

      if (changed) writeList(key, items);
    });
  }

  function saveIncorrectForExam(examTitle) {
    var templates = getTemplates();
    var targetTemplates = examTitle
      ? templates.filter(function (tpl) { return tpl.title === examTitle; })
      : templates;

    targetTemplates.forEach(function (template) {
      if (!Array.isArray(template.questions)) return;
      template.questions.forEach(function (question, questionIndex) {
        var key = template.title + "::" + question.text;
        var selected = selections[key];
        if (selected && selected !== question.correctAnswer) {
          upsertQuestion(KEYS.incorrect, {
            id: question.id,
            templateId: template.id,
            questionIndex: questionIndex,
            sourceExam: template.title,
            question: question.text,
            options: question.options,
            correctAnswer: question.correctAnswer,
            explanation: question.explanation,
            selectedAnswer: selected,
            addedAt: new Date().toISOString()
          });
        }
        delete selections[key];
      });
    });

    attachLatestAttemptIds(examTitle);
  }

  function injectStyles() {
    if (document.getElementById("review-collections-styles")) return;
    var style = document.createElement("style");
    style.id = "review-collections-styles";
    style.textContent = [
      "#reviewCollectionsButton{position:static;border:0;border-radius:999px;padding:10px 16px;background:#4f46e5;color:#fff;font-size:13px;font-weight:800;box-shadow:0 8px 24px rgba(79,70,229,.28);cursor:pointer;white-space:nowrap;pointer-events:auto}",
      "#reviewCollectionsButton[hidden]{display:none!important}",
      "#rcBottomDock{position:fixed;left:0;right:0;bottom:0;z-index:10000;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 20px;background:rgba(255,255,255,.92);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);border-top:1px solid #e2e8f0;box-shadow:0 -4px 18px rgba(15,23,42,.06)}",
      "#rcBottomDock[hidden]{display:none!important}",
      "body.rc-dock-active{padding-bottom:76px!important}",
      "#reviewCollectionsModal{position:fixed;inset:0;z-index:10002;background:rgba(15,23,42,.45);display:none;align-items:center;justify-content:center;padding:20px}",
      "#reviewCollectionsModal.open{display:flex}",
      ".rc-panel{width:min(760px,100%);max-height:82vh;overflow:hidden;background:#fff;border-radius:18px;box-shadow:0 24px 70px rgba(15,23,42,.28)}",
      ".rc-header{display:flex;align-items:center;justify-content:space-between;padding:18px 20px;border-bottom:1px solid #e2e8f0}",
      ".rc-header h2{margin:0;color:#0f172a;font-size:20px}",
      ".rc-close{border:0;background:#e2e8f0;width:34px;height:34px;border-radius:50%;cursor:pointer;font-size:18px}",
      ".rc-tabs{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:12px 20px;border-bottom:1px solid #e2e8f0;flex-wrap:wrap}",
      ".rc-tabs-group{display:flex;gap:8px;flex-wrap:wrap}",
      ".rc-print-btn{border:1px solid #c7d2fe;background:#eef2ff;color:#4338ca;border-radius:9px;padding:8px 12px;font-weight:800;font-size:13px;cursor:pointer;display:inline-flex;align-items:center;gap:6px;transition:background .15s,border-color .15s}",
      ".rc-print-btn:hover{background:#e0e7ff;border-color:#a5b4fc}",
      ".rc-print-btn:disabled{opacity:.45;cursor:not-allowed}",
      ".rc-tab{border:0;border-radius:9px;padding:9px 12px;background:#f1f5f9;color:#475569;font-weight:800;cursor:pointer}",
      ".rc-tab.active{background:#4f46e5;color:#fff}",
      ".rc-list{padding:16px 20px;overflow:auto;max-height:58vh}",
      ".rc-question-highlight{outline:3px solid #6366f1!important;outline-offset:8px;border-radius:12px;background:#eef2ff!important;box-shadow:0 0 0 8px rgba(99,102,241,.14)!important;scroll-margin-top:96px;transition:background .25s ease}",
      ".rc-card{border:1px solid #e2e8f0;border-radius:12px;padding:14px;margin-bottom:12px;cursor:pointer;transition:border-color .15s,background .15s}",
      ".rc-card:hover{border-color:#a5b4fc;background:#fafaff}",
      ".rc-card-head{display:flex;justify-content:space-between;gap:12px;align-items:flex-start}",
      ".rc-card-actions{display:flex;gap:6px;flex-shrink:0}",
      ".rc-card h3{margin:0 0 8px;font-size:15px;color:#0f172a}",
      ".rc-source{color:#64748b;font-size:12px}",
      ".rc-copy{border:1px solid #cbd5e1;background:#f8fafc;color:#334155;border-radius:8px;padding:6px 9px;cursor:pointer;font-weight:700;font-size:12px;height:fit-content;white-space:nowrap;transition:background .15s,color .15s,border-color .15s}",
      ".rc-copy:hover{background:#eef2ff;border-color:#a5b4fc;color:#4338ca}",
      ".rc-copy.copied{background:#dcfce7;border-color:#86efac;color:#15803d}",
      ".rc-review-copy-wrap{margin-top:10px;display:flex;justify-content:flex-end}",
      ".rc-remove{border:0;background:#fee2e2;color:#b91c1c;border-radius:8px;padding:6px 8px;cursor:pointer;font-weight:700;font-size:12px;height:fit-content}",
      ".rc-answer{margin-top:8px;font-size:13px;color:#334155}",
      ".rc-correct{color:#15803d;font-weight:800}",
      ".rc-wrong{color:#dc2626;font-weight:800}",
      "#dailyStreakBadge{position:static;display:inline-flex;align-items:center;gap:9px;border:1px solid #cbd5e1;border-radius:999px;padding:7px 14px 7px 10px;background:linear-gradient(135deg,#ffffff 0%,#f0fdf4 100%);color:#0f172a;font-size:13px;font-weight:800;box-shadow:0 3px 12px rgba(15,23,42,.08);cursor:pointer;white-space:nowrap;transition:transform .16s ease,box-shadow .16s ease,border-color .16s ease}",
      "#dailyStreakBadge:hover{transform:translateY(-1px);border-color:#6ee7b7;box-shadow:0 8px 20px rgba(16,185,129,.18)}",
      "#dailyStreakBadge.rc-streak-hot{border-color:#6ee7b7;background:linear-gradient(135deg,#ecfdf5 0%,#eef2ff 100%)}",
      "#dailyStreakBadge.rc-streak-warm{border-color:#fcd34d;background:linear-gradient(135deg,#fffbeb 0%,#ffffff 100%)}",
      "#dailyStreakBadge[hidden]{display:none!important}",
      ".rc-streak-dot{position:relative;width:10px;height:10px;border-radius:50%;background:#94a3b8;flex-shrink:0}",
      ".rc-streak-dot.active{background:#10b981;box-shadow:0 0 0 3px rgba(16,185,129,.25)}",
      ".rc-streak-dot.active::after{content:'';position:absolute;inset:-4px;border-radius:50%;border:2px solid rgba(16,185,129,.45);animation:rcPulse 2s ease-out infinite}",
      ".rc-streak-dot.alive{background:#f59e0b;box-shadow:0 0 0 3px rgba(245,158,11,.24)}",
      ".rc-streak-dot.alive::after{content:'';position:absolute;inset:-4px;border-radius:50%;border:2px solid rgba(245,158,11,.42);animation:rcPulse 2.4s ease-out infinite}",
      "@keyframes rcPulse{0%{transform:scale(.85);opacity:.9}70%{transform:scale(1.5);opacity:0}100%{transform:scale(1.5);opacity:0}}",
      ".rc-mini-week{display:inline-flex;align-items:center;gap:3px;padding:3px 6px;border-radius:999px;background:rgba(15,23,42,.05)}",
      ".rc-mini-dot{width:6px;height:6px;border-radius:2px;background:#cbd5e1}",
      ".rc-mini-dot.l1{background:#86efac}",
      ".rc-mini-dot.l2{background:#22c55e}",
      ".rc-mini-dot.l3{background:#059669}",
      ".rc-mini-dot.today{outline:1.5px solid #4f46e5;outline-offset:1px}",
      ".rc-streak-pill-text{display:inline-flex;align-items:center;gap:6px}",
      ".rc-streak-count{color:#059669;font-weight:900}",
      ".rc-streak-count.warm{color:#d97706}",
      ".rc-streak-sep{color:#94a3b8;font-weight:600}",
      "#dailyStreakPopover{position:fixed;left:20px;bottom:70px;z-index:10002;width:312px;max-width:calc(100vw - 24px);background:#fff;border:1px solid #e2e8f0;border-radius:18px;padding:16px;box-shadow:0 24px 60px rgba(15,23,42,.22);display:none;color:#0f172a;transform-origin:bottom left;animation:rcPopIn .18s ease-out}",
      "#dailyStreakPopover.open{display:block}",
      "@keyframes rcPopIn{from{opacity:0;transform:translateY(8px) scale(.97)}to{opacity:1;transform:translateY(0) scale(1)}}",
      ".rc-sp-hero{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;padding-bottom:12px;border-bottom:1px solid #e2e8f0}",
      ".rc-sp-hero-left{display:flex;align-items:center;gap:10px}",
      ".rc-sp-flame{width:38px;height:38px;border-radius:12px;display:flex;align-items:center;justify-content:center;font-size:19px;background:linear-gradient(135deg,#f1f5f9,#e2e8f0);flex-shrink:0}",
      ".rc-sp-flame.hot{background:linear-gradient(135deg,#10b981,#4f46e5);color:#fff;box-shadow:0 6px 16px rgba(16,185,129,.28)}",
      ".rc-sp-flame.warm{background:linear-gradient(135deg,#f59e0b,#f97316);color:#fff;box-shadow:0 6px 16px rgba(245,158,11,.28)}",
      ".rc-sp-headline{font-size:16px;font-weight:900;letter-spacing:-.01em;line-height:1.15;color:#0f172a}",
      ".rc-sp-sub{font-size:11.5px;color:#64748b;margin-top:2px;line-height:1.3}",
      ".rc-sp-x{border:0;background:#f1f5f9;color:#475569;width:26px;height:26px;border-radius:50%;cursor:pointer;font-size:16px;line-height:1;display:flex;align-items:center;justify-content:center;flex-shrink:0}",
      ".rc-sp-x:hover{background:#e2e8f0;color:#0f172a}",
      ".rc-sp-cal-head{display:flex;align-items:center;justify-content:space-between;margin:12px 0 8px}",
      ".rc-sp-month{font-size:13px;font-weight:800;color:#0f172a}",
      ".rc-sp-nav{display:flex;gap:4px}",
      ".rc-sp-nav button{border:1px solid #e2e8f0;background:#f8fafc;color:#334155;width:26px;height:26px;border-radius:8px;cursor:pointer;font-size:14px;font-weight:800;line-height:1;display:flex;align-items:center;justify-content:center}",
      ".rc-sp-nav button:hover{background:#eef2ff;border-color:#a5b4fc;color:#4338ca}",
      ".rc-sp-weekdays,.rc-sp-days{display:grid;grid-template-columns:repeat(7,1fr);gap:5px}",
      ".rc-sp-weekdays{margin-bottom:5px}",
      ".rc-sp-weekdays span{text-align:center;font-size:10px;font-weight:800;color:#94a3b8;text-transform:uppercase;letter-spacing:.03em}",
      ".rc-sp-day{position:relative;height:31px;border:1px solid transparent;border-radius:8px;background:#f1f5f9;color:#475569;font-size:11.5px;font-weight:700;cursor:pointer;display:flex;align-items:center;justify-content:center;padding:0;transition:transform .1s,border-color .12s}",
      ".rc-sp-day:hover{transform:scale(1.06);border-color:#6366f1}",
      ".rc-sp-day.empty{background:transparent;cursor:default;pointer-events:none}",
      ".rc-sp-day.future{opacity:.38}",
      ".rc-sp-day.l1{background:#dcfce7;color:#166534}",
      ".rc-sp-day.l2{background:#4ade80;color:#064e3b;font-weight:800}",
      ".rc-sp-day.l3{background:#059669;color:#fff;font-weight:900;box-shadow:0 2px 6px rgba(5,150,105,.28)}",
      ".rc-sp-day.today{outline:2px solid #4f46e5;outline-offset:1px}",
      ".rc-sp-day.selected{box-shadow:0 0 0 2px #0f172a}",
      ".rc-sp-day-detail{margin-top:9px;padding:7px 10px;border-radius:10px;background:#f8fafc;border:1px solid #e2e8f0;font-size:11.5px;color:#334155;display:flex;align-items:center;justify-content:space-between;gap:8px}",
      ".rc-sp-day-detail strong{color:#0f172a}",
      ".rc-sp-legend{display:flex;align-items:center;justify-content:flex-end;gap:4px;margin-top:8px;font-size:10px;color:#64748b;font-weight:700}",
      ".rc-sp-lg{width:10px;height:10px;border-radius:3px;background:#f1f5f9;display:inline-block}",
      ".rc-sp-lg.l1{background:#dcfce7}",
      ".rc-sp-lg.l2{background:#4ade80}",
      ".rc-sp-lg.l3{background:#059669}",
      ".rc-sp-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:7px;margin-top:11px;padding-top:11px;border-top:1px solid #e2e8f0}",
      ".rc-sp-stat{background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:7px 6px;text-align:center}",
      ".rc-sp-val{font-size:16px;font-weight:900;color:#0f172a;line-height:1.15}",
      ".rc-sp-lbl{font-size:10px;color:#64748b;font-weight:700;margin-top:2px}",
      "@media (max-width:480px){#rcBottomDock{padding:9px 12px;gap:8px}#dailyStreakBadge,#reviewCollectionsButton{font-size:12px;padding:7px 11px}.rc-mini-week{display:none}#dailyStreakPopover{left:12px;bottom:64px;width:calc(100vw - 24px)}}"
    ].join("");
    document.head.appendChild(style);
  }

  function formatExplainPrompt(item) {
    var lines = ["Explain why I got this wrong simply, with a short example or memory tip:", ""];
    if (item.sourceExam) lines.push("Exam: " + item.sourceExam);
    lines.push("Question: " + (item.question || ""));
    if (Array.isArray(item.options) && item.options.length) {
      lines.push("Options:");
      item.options.forEach(function (opt, i) {
        lines.push(String.fromCharCode(65 + i) + ") " + opt);
      });
    }
    if (item.selectedAnswer) {
      lines.push("My answer: " + item.selectedAnswer);
    }
    if (item.correctAnswer) {
      lines.push("Correct answer: " + item.correctAnswer);
    }
    if (item.explanation) {
      lines.push("Current note: " + item.explanation);
    }
    return lines.join("\n");
  }

  function copyTextToClipboard(text, btn) {
    function markCopied() {
      if (!btn) return;
      var original = btn.dataset.originalLabel || btn.textContent;
      btn.dataset.originalLabel = original;
      btn.textContent = "Copied!";
      btn.classList.add("copied");
      window.setTimeout(function () {
        btn.textContent = original;
        btn.classList.remove("copied");
      }, 1700);
    }

    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      navigator.clipboard.writeText(text).then(markCopied).catch(function () {
        fallbackCopy(text, markCopied);
      });
      return;
    }
    fallbackCopy(text, markCopied);
  }

  function fallbackCopy(text, onDone) {
    try {
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.top = "-9999px";
      ta.style.left = "-9999px";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
      if (onDone) onDone();
    } catch (err) {
      console.error("Copy failed:", err);
    }
  }

  function buildPrintSheetHtml(title, items, isIncorrect) {
    var user = String(localStorage.getItem("pdf_test_prep_current_user") || "Guest User");
    var dateStr = new Date().toLocaleDateString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric"
    });

    var cardsHtml = items.map(function (item, i) {
      var optionsHtml = "";
      if (Array.isArray(item.options) && item.options.length) {
        optionsHtml = '<div class="ps-opts">' + item.options.map(function (opt, idx) {
          return '<span>' + String.fromCharCode(65 + idx) + ") " + escapeHtml(opt) + "</span>";
        }).join("") + "</div>";
      }
      var wrongHtml = (isIncorrect && item.selectedAnswer)
        ? '<div class="ps-wrong">Your answer: ' + escapeHtml(item.selectedAnswer) + "</div>"
        : "";
      var explainHtml = item.explanation
        ? '<div class="ps-note"><strong>Note:</strong> ' + escapeHtml(item.explanation) + "</div>"
        : "";

      return (
        '<article class="ps-card">' +
        '<div class="ps-qhead"><span class="ps-num">Q' + (i + 1) + '</span><span class="ps-src">' + escapeHtml(item.sourceExam || "") + "</span></div>" +
        '<div class="ps-qtext">' + escapeHtml(item.question || "") + "</div>" +
        optionsHtml +
        wrongHtml +
        '<div class="ps-correct">Answer: ' + escapeHtml(item.correctAnswer || "") + "</div>" +
        explainHtml +
        "</article>"
      );
    }).join("");

    return [
      "<!doctype html><html lang='en'><head><meta charset='UTF-8'><title>" + escapeHtml(title) + "</title>",
      "<style>",
      "*{box-sizing:border-box}",
      "body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:0;padding:20px;color:#0f172a;background:#f8fafc;line-height:1.4}",
      ".ps-toolbar{display:flex;align-items:center;justify-content:space-between;gap:12px;max-width:960px;margin:0 auto 16px;padding:12px 16px;background:#fff;border:1px solid #e2e8f0;border-radius:12px}",
      ".ps-toolbar button{border:0;border-radius:8px;padding:9px 14px;font-weight:700;cursor:pointer;font-size:13px}",
      ".ps-btn-print{background:#4f46e5;color:#fff}",
      ".ps-btn-close{background:#e2e8f0;color:#1e293b;margin-left:8px}",
      ".ps-sheet{max-width:960px;margin:0 auto;background:#fff;padding:24px 28px;border-radius:12px;border:1px solid #e2e8f0}",
      ".ps-header{display:flex;justify-content:space-between;align-items:flex-end;border-bottom:2px solid #0f172a;padding-bottom:10px;margin-bottom:18px}",
      ".ps-header h1{margin:0;font-size:20px;letter-spacing:-.02em}",
      ".ps-meta{font-size:12px;color:#475569;text-align:right}",
      ".ps-grid{column-count:2;column-gap:18px}",
      ".ps-card{break-inside:avoid;page-break-inside:avoid;border:1px solid #cbd5e1;border-radius:8px;padding:10px 12px;margin-bottom:12px;background:#fff}",
      ".ps-qhead{display:flex;justify-content:space-between;gap:8px;align-items:center;margin-bottom:4px}",
      ".ps-num{font-size:11px;font-weight:800;color:#4f46e5;background:#eef2ff;padding:2px 6px;border-radius:4px}",
      ".ps-src{font-size:10.5px;color:#64748b;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:75%}",
      ".ps-qtext{font-size:12.5px;font-weight:700;margin-bottom:6px;color:#0f172a}",
      ".ps-opts{display:flex;flex-direction:column;gap:2px;font-size:11px;color:#475569;margin-bottom:6px;padding-left:6px}",
      ".ps-wrong{font-size:11.5px;color:#b91c1c;font-weight:700;margin-bottom:2px}",
      ".ps-correct{font-size:11.5px;color:#15803d;font-weight:800}",
      ".ps-note{font-size:11px;color:#334155;margin-top:5px;padding-top:5px;border-top:1px dashed #cbd5e1}",
      "@media (max-width:680px){.ps-grid{column-count:1}}",
      "@media print{body{background:#fff;padding:0}.ps-toolbar{display:none!important}.ps-sheet{border:0;border-radius:0;padding:0;max-width:none}.ps-card{border-color:#94a3b8}}",
      "</style></head><body>",
      '<div class="ps-toolbar"><div style="font-weight:700;font-size:14px">Print-Ready Revision Sheet &bull; ' + items.length + " question" + (items.length === 1 ? "" : "s") + '</div><div><button class="ps-btn-print" onclick="window.print()">Print / Save as PDF</button><button class="ps-btn-close" onclick="window.close()">Close</button></div></div>',
      '<div class="ps-sheet">',
      '<div class="ps-header"><div><h1>' + escapeHtml(title) + '</h1><div style="font-size:12px;color:#475569;margin-top:2px">Examsure Revision Sheet</div></div><div class="ps-meta">' + escapeHtml(user) + "<br>" + escapeHtml(dateStr) + " &bull; " + items.length + " Qs</div></div>",
      '<div class="ps-grid">' + cardsHtml + "</div>",
      "</div></body></html>"
    ].join("");
  }

  function openPrintSheet() {
    var key = activeTab === "incorrect" ? KEYS.incorrect : KEYS.marked;
    var items = readList(key);
    if (!items.length) return;

    var isIncorrect = activeTab === "incorrect";
    var title = isIncorrect ? "Incorrect Questions Sheet" : "Marked Questions Sheet";
    var html = buildPrintSheetHtml(title, items, isIncorrect);

    var printWin = window.open("", "_blank");
    if (printWin) {
      printWin.document.open();
      printWin.document.write(html);
      printWin.document.close();
      return;
    }

    var blob = new Blob([html], { type: "text/html" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = isIncorrect ? "examsure-incorrect-sheet.html" : "examsure-marked-sheet.html";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
  }

  function toDayKey(date) {
    var y = date.getFullYear();
    var m = String(date.getMonth() + 1).padStart(2, "0");
    var d = String(date.getDate()).padStart(2, "0");
    return y + "-" + m + "-" + d;
  }

  function getHeatLevel(questions) {
    if (!questions || questions <= 0) return "";
    if (questions <= 10) return "l1";
    if (questions <= 25) return "l2";
    return "l3";
  }

  function computeDailyStats() {
    var attempts = getAttemptsForCurrentUser();
    var now = new Date();
    var todayKey = toDayKey(now);
    var yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    var yesterdayKey = toDayKey(yesterday);

    var todayQuestions = 0;
    var todayExams = 0;
    var activeDaysMap = {};
    var dayTotals = {};

    attempts.forEach(function (attempt) {
      if (!attempt || !attempt.completedAt) return;
      var dt = new Date(attempt.completedAt);
      if (isNaN(dt.getTime())) return;
      var dk = toDayKey(dt);
      var qCount = Number(attempt.totalQuestions);
      if (!Number.isFinite(qCount) || qCount <= 0) {
        qCount = Array.isArray(attempt.answers) ? attempt.answers.length : 0;
      }
      activeDaysMap[dk] = true;
      if (!dayTotals[dk]) dayTotals[dk] = { questions: 0, exams: 0 };
      dayTotals[dk].questions += qCount;
      dayTotals[dk].exams += 1;
      if (dk === todayKey) {
        todayExams += 1;
        todayQuestions += qCount;
      }
    });

    var sortedDays = Object.keys(activeDaysMap).sort();
    var bestStreak = 0;
    var running = 0;
    for (var i = 0; i < sortedDays.length; i++) {
      if (i === 0) {
        running = 1;
      } else {
        var prev = new Date(sortedDays[i - 1] + "T00:00:00");
        var curr = new Date(sortedDays[i] + "T00:00:00");
        var diffDays = Math.round((curr - prev) / 86400000);
        running = diffDays === 1 ? running + 1 : 1;
      }
      if (running > bestStreak) bestStreak = running;
    }

    var currentStreak = 0;
    var practicedToday = !!activeDaysMap[todayKey];
    var streakAlive = !practicedToday && !!activeDaysMap[yesterdayKey];
    var cursor = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (practicedToday ? 0 : 1));
    while (activeDaysMap[toDayKey(cursor)]) {
      currentStreak += 1;
      cursor.setDate(cursor.getDate() - 1);
    }

    var last7 = [];
    for (var d = 6; d >= 0; d--) {
      var dt7 = new Date(now.getFullYear(), now.getMonth(), now.getDate() - d);
      var k7 = toDayKey(dt7);
      var info7 = dayTotals[k7] || { questions: 0, exams: 0 };
      last7.push({
        key: k7,
        level: getHeatLevel(info7.questions),
        isToday: d === 0,
        questions: info7.questions
      });
    }

    return {
      todayKey: todayKey,
      todayQuestions: todayQuestions,
      todayExams: todayExams,
      currentStreak: currentStreak,
      bestStreak: bestStreak,
      activeDays: sortedDays.length,
      practicedToday: practicedToday,
      streakAlive: streakAlive,
      dayTotals: dayTotals,
      last7: last7
    };
  }

  function renderStreakPopover(stats) {
    var pop = document.getElementById("dailyStreakPopover");
    if (!pop) return;
    if (!calSelectedDayKey) calSelectedDayKey = stats.todayKey;

    var monthStart = new Date(calViewYear, calViewMonth, 1);
    var monthLabel = monthStart.toLocaleDateString(undefined, { month: "long", year: "numeric" });
    var daysInMonth = new Date(calViewYear, calViewMonth + 1, 0).getDate();
    var startOffset = (monthStart.getDay() + 6) % 7; // Mon = 0 .. Sun = 6

    var cellsHtml = "";
    for (var e = 0; e < startOffset; e++) {
      cellsHtml += '<span class="rc-sp-day empty"></span>';
    }
    for (var day = 1; day <= daysInMonth; day++) {
      var cellDate = new Date(calViewYear, calViewMonth, day);
      var ck = toDayKey(cellDate);
      var info = stats.dayTotals[ck] || { questions: 0, exams: 0 };
      var lvl = getHeatLevel(info.questions);
      var cls = ["rc-sp-day"];
      if (lvl) cls.push(lvl);
      if (ck === stats.todayKey) cls.push("today");
      if (ck === calSelectedDayKey) cls.push("selected");
      if (ck > stats.todayKey) cls.push("future");
      var tip = ck + ": " + info.questions + " Qs (" + info.exams + " exam" + (info.exams === 1 ? "" : "s") + ")";
      cellsHtml += '<button type="button" class="' + cls.join(" ") + '" data-day="' + ck + '" title="' + escapeHtml(tip) + '">' + day + "</button>";
    }

    var selInfo = stats.dayTotals[calSelectedDayKey] || { questions: 0, exams: 0 };
    var selDateObj = new Date(calSelectedDayKey + "T00:00:00");
    var selLabel = isNaN(selDateObj.getTime())
      ? calSelectedDayKey
      : selDateObj.toLocaleDateString(undefined, { month: "short", day: "numeric" });
    var detailRight = selInfo.questions > 0
      ? "<strong>" + selInfo.questions + " Q" + (selInfo.questions === 1 ? "" : "s") + "</strong> &middot; " + selInfo.exams + " exam" + (selInfo.exams === 1 ? "" : "s")
      : "No exams logged";

    var flameCls = stats.practicedToday ? "hot" : (stats.streakAlive ? "warm" : "");
    var headline = stats.currentStreak > 0
      ? stats.currentStreak + "-Day Streak"
      : "Start Your Streak";
    var sub = stats.practicedToday
      ? "Locked in for today — keep the chain glowing!"
      : (stats.streakAlive
          ? "Finish 1 test today to keep your streak alive."
          : "Complete a test today to light up the calendar.");

    pop.innerHTML =
      '<div class="rc-sp-hero">' +
      '<div class="rc-sp-hero-left">' +
      '<div class="rc-sp-flame ' + flameCls + '">' + (stats.practicedToday ? "&#128293;" : (stats.streakAlive ? "&#9889;" : "&#10024;")) + "</div>" +
      '<div><div class="rc-sp-headline">' + headline + '</div><div class="rc-sp-sub">' + sub + "</div></div>" +
      "</div>" +
      '<button type="button" class="rc-sp-x" id="rcCalClose" aria-label="Close calendar">&times;</button>' +
      "</div>" +
      '<div class="rc-sp-cal-head">' +
      '<div class="rc-sp-month">' + escapeHtml(monthLabel) + "</div>" +
      '<div class="rc-sp-nav">' +
      '<button type="button" id="rcCalPrev" aria-label="Previous month">&lsaquo;</button>' +
      '<button type="button" id="rcCalNext" aria-label="Next month">&rsaquo;</button>' +
      "</div>" +
      "</div>" +
      '<div class="rc-sp-weekdays"><span>M</span><span>T</span><span>W</span><span>T</span><span>F</span><span>S</span><span>S</span></div>' +
      '<div class="rc-sp-days">' + cellsHtml + "</div>" +
      '<div class="rc-sp-day-detail"><span>' + escapeHtml(selLabel) + "</span><span>" + detailRight + "</span></div>" +
      '<div class="rc-sp-legend"><span>Less</span><span class="rc-sp-lg"></span><span class="rc-sp-lg l1"></span><span class="rc-sp-lg l2"></span><span class="rc-sp-lg l3"></span><span>More</span></div>' +
      '<div class="rc-sp-grid">' +
      '<div class="rc-sp-stat"><div class="rc-sp-val">' + stats.todayQuestions + '</div><div class="rc-sp-lbl">Total Qs Today</div></div>' +
      '<div class="rc-sp-stat"><div class="rc-sp-val">' + stats.bestStreak + '</div><div class="rc-sp-lbl">Best Streak</div></div>' +
      '<div class="rc-sp-stat"><div class="rc-sp-val">' + stats.activeDays + '</div><div class="rc-sp-lbl">Active Days</div></div>' +
      "</div>";
  }

  function updateStreakBadge(force) {
    var badge = document.getElementById("dailyStreakBadge");
    if (!badge) return;
    var stats = computeDailyStats();
    var dotClass = stats.practicedToday ? "active" : (stats.streakAlive ? "alive" : "");
    var sig = [
      stats.todayQuestions, stats.todayExams, stats.currentStreak, stats.bestStreak,
      stats.activeDays, dotClass, calViewYear, calViewMonth, calSelectedDayKey
    ].join("|");
    if (!force && sig === lastStreakSignature) return;
    lastStreakSignature = sig;

    badge.classList.toggle("rc-streak-hot", stats.practicedToday);
    badge.classList.toggle("rc-streak-warm", stats.streakAlive);

    var miniDotsHtml = stats.last7.map(function (d) {
      var cls = ["rc-mini-dot"];
      if (d.level) cls.push(d.level);
      if (d.isToday) cls.push("today");
      return '<span class="' + cls.join(" ") + '" title="' + d.key + ": " + d.questions + ' Qs"></span>';
    }).join("");

    var streakLabelClass = "rc-streak-count" + (stats.streakAlive ? " warm" : "");
    badge.innerHTML =
      '<span class="rc-streak-dot ' + dotClass + '"></span>' +
      '<span class="rc-streak-pill-text">' +
      "<span>" + stats.todayQuestions + " Q" + (stats.todayQuestions === 1 ? "" : "s") + " today</span>" +
      '<span class="rc-streak-sep">&middot;</span>' +
      '<span class="' + streakLabelClass + '">' + (stats.currentStreak > 0 ? "&#128293; " : "") + stats.currentStreak + "d</span>" +
      "</span>" +
      '<span class="rc-mini-week" aria-hidden="true">' + miniDotsHtml + "</span>";

    renderStreakPopover(stats);
  }

  function injectReviewCopyButtons() {
    var heading = Array.from(document.querySelectorAll("h3")).find(function (el) {
      return normalize(el.textContent).toLowerCase() === "detailed question review & timings";
    });
    if (!heading) return;

    var questionList = heading.parentElement && heading.parentElement.nextElementSibling && heading.parentElement.nextElementSibling.classList.contains("divide-y")
      ? heading.parentElement.nextElementSibling
      : heading.nextElementSibling;
    if (!questionList) return;

    var templates = getTemplates();
    var cards = Array.from(questionList.children);

    cards.forEach(function (card) {
      if (card.querySelector(".rc-review-copy-btn")) return;
      var p = card.querySelector("p");
      if (!p) return;
      var qText = normalize(p.textContent);
      if (!qText) return;

      var matchedTpl = null;
      var matchedQ = null;
      for (var t = 0; t < templates.length; t++) {
        var qs = templates[t].questions;
        if (!Array.isArray(qs)) continue;
        var found = qs.find(function (q) { return normalize(q.text) === qText; });
        if (found) {
          matchedTpl = templates[t];
          matchedQ = found;
          break;
        }
      }

      var wrap = document.createElement("div");
      wrap.className = "rc-review-copy-wrap";
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "rc-copy rc-review-copy-btn";
      btn.textContent = "Copy to Explain";
      btn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        var item = {
          sourceExam: matchedTpl ? matchedTpl.title : "",
          question: matchedQ ? matchedQ.text : qText,
          options: matchedQ && Array.isArray(matchedQ.options) ? matchedQ.options : [],
          correctAnswer: matchedQ ? matchedQ.correctAnswer : "",
          explanation: matchedQ ? matchedQ.explanation : "",
          selectedAnswer: ""
        };
        if (!item.correctAnswer) {
          var cardText = normalize(card.innerText || card.textContent || "");
          var cm = cardText.match(/Correct Answer:?\s*([^|]+?)(?:\s+Explanation|$)/i);
          if (cm) item.correctAnswer = cm[1].trim();
        }
        copyTextToClipboard(formatExplainPrompt(item), btn);
      });
      wrap.appendChild(btn);
      card.appendChild(wrap);
    });
  }

  function renderList() {
    var list = document.getElementById("reviewCollectionsList");
    if (!list) return;

    var key = activeTab === "incorrect" ? KEYS.incorrect : KEYS.marked;
    var items = readList(key);

    document.querySelectorAll(".rc-tab").forEach(function (tab) {
      tab.classList.toggle("active", tab.dataset.tab === activeTab);
    });

    var printBtn = document.getElementById("rcPrintSheetBtn");
    if (printBtn) printBtn.disabled = !items.length;

    if (!items.length) {
      list.innerHTML = '<div class="rc-empty">No ' + (activeTab === "incorrect" ? "incorrect" : "marked") + " questions saved yet.</div>";
      return;
    }

    list.innerHTML = items.map(function (item, index) {
      var answerHtml = activeTab === "incorrect"
        ? '<div class="rc-answer"><span class="rc-wrong">Your answer: ' + escapeHtml(item.selectedAnswer) + '</span><br><span class="rc-correct">Correct answer: ' + escapeHtml(item.correctAnswer) + "</span></div>"
        : '<div class="rc-answer"><span class="rc-correct">Correct answer: ' + escapeHtml(item.correctAnswer) + "</span></div>";
      var explanationHtml = item.explanation
        ? '<div class="rc-answer">' + escapeHtml(item.explanation) + "</div>"
        : "";

      return (
        '<article class="rc-card" data-index="' + index + '" role="button" tabindex="0">' +
        '<div class="rc-card-head">' +
        "<div><h3>" + escapeHtml(item.question) + '</h3><div class="rc-source">' + escapeHtml(item.sourceExam) + "</div></div>" +
        '<div class="rc-card-actions">' +
        '<button type="button" class="rc-copy" data-index="' + index + '">Copy to Explain</button>' +
        '<button type="button" class="rc-remove" data-index="' + index + '">Delete</button>' +
        "</div>" +
        "</div>" +
        answerHtml +
        explanationHtml +
        "</article>"
      );
    }).join("");
  }

  function clearHighlights() {
    document.querySelectorAll(".rc-question-highlight").forEach(function (el) {
      el.classList.remove("rc-question-highlight");
    });
  }

  function highlightQuestion(questionText, questionIndex, questionList) {
    var target = normalize(questionText);
    var cards = Array.from(questionList.children);
    var card = null;

    if (Number.isInteger(questionIndex) && questionIndex >= 0 && cards[questionIndex]) {
      var p = cards[questionIndex].querySelector("p");
      if (p && normalize(p.textContent) === target) {
        card = cards[questionIndex];
      }
    }

    if (!card) {
      card = cards.find(function (el) {
        var p = el.querySelector("p");
        return p && normalize(p.textContent) === target;
      });
    }

    if (!card && Number.isInteger(questionIndex) && questionIndex >= 0) {
      card = cards[questionIndex];
    }

    if (!card) return false;

    clearHighlights();
    card.classList.add("rc-question-highlight");
    window.requestAnimationFrame(function () {
      card.scrollIntoView({ behavior: "smooth", block: "center" });
    });
    return true;
  }

  function clearPendingTimers() {
    if (navTimer) {
      window.clearTimeout(navTimer);
      navTimer = null;
    }
    if (rowTimer) {
      window.clearInterval(rowTimer);
      rowTimer = null;
    }
  }

  function openExamLog(template, item, questionIndex) {
    clearPendingTimers();

    var allAttempts = getAttemptsForCurrentUser();
    var byId = allAttempts.filter(function (attempt) {
      return attempt.testId === template.id;
    });
    var matches = byId.length ? byId : allAttempts.filter(function (attempt) {
      return attempt.testTitle === template.title || attempt.testTitle === item.sourceExam;
    });

    if (!matches.length) {
      console.error("No saved attempt found for exam:", template.title);
      return;
    }

    var attempt = item.attemptId
      ? matches.find(function (a) { return a.id === item.attemptId; })
      : null;

    if (!attempt) {
      attempt = matches.slice().reverse().find(function (a) {
        return Array.isArray(a.answers) && a.answers.some(function (ans) {
          return ans.questionId === item.id;
        });
      }) || matches[matches.length - 1];
    }

    pendingReview = {
      attemptId: attempt.id,
      questionIndex: questionIndex,
      questionText: item.question,
      ready: false
    };

    var backBtn = Array.from(document.querySelectorAll("button")).find(function (btn) {
      return normalize(btn.textContent) === "Back to Dashboard";
    });
    if (backBtn) backBtn.click();

    navTimer = window.setTimeout(function () {
      navTimer = null;
      var analyticsTab = Array.from(document.querySelectorAll("button")).find(function (btn) {
        return normalize(btn.textContent).indexOf("Performance Analytics") === 0;
      });
      if (analyticsTab) analyticsTab.click();
    }, backBtn ? 250 : 0);

    var reversedAttempts = allAttempts.slice().reverse();
    var expectedRowIndex = reversedAttempts.findIndex(function (a) {
      return a.id === attempt.id;
    });
    var expectedTitle = normalize(attempt.testTitle || template.title || item.sourceExam);

    function clickTargetRow() {
      var rows = Array.from(document.querySelectorAll("tbody tr"));
      if (!rows.length) return false;

      if (expectedRowIndex >= 0 && rows.length === reversedAttempts.length && rows[expectedRowIndex]) {
        var text = normalize(rows[expectedRowIndex].textContent);
        if (!expectedTitle || text.indexOf(expectedTitle) >= 0) {
          rows[expectedRowIndex].click();
          if (pendingReview) pendingReview.ready = true;
          return true;
        }
      }

      var matchingRows = rows.filter(function (row) {
        var text = normalize(row.textContent);
        return text.indexOf(normalize(template.title)) >= 0 ||
          text.indexOf(normalize(item.sourceExam)) >= 0;
      });
      if (!matchingRows.length) return false;

      if (attempt.completedAt) {
        var formattedDate = normalize(new Date(attempt.completedAt).toLocaleDateString(undefined, {
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit"
        }));
        var dateMatch = matchingRows.find(function (row) {
          return normalize(row.textContent).indexOf(formattedDate) >= 0;
        });
        if (dateMatch) {
          dateMatch.click();
          if (pendingReview) pendingReview.ready = true;
          return true;
        }
      }

      matchingRows[0].click();
      if (pendingReview) pendingReview.ready = true;
      return true;
    }

    var tries = 0;
    rowTimer = window.setInterval(function () {
      tries += 1;
      if (clickTargetRow() || tries >= 40) {
        clearPendingTimers();
      }
    }, 250);
  }

  function openCollectionItem(item) {
    if (!item) return;

    var template = findTemplate(item);
    var missingTemplate = !template;
    var questionIndex = Number.isInteger(item.questionIndex) ? item.questionIndex : -1;

    if (template && Array.isArray(template.questions)) {
      var normalizedText = normalize(item.question);
      var candidate = questionIndex >= 0 && questionIndex < template.questions.length
        ? template.questions[questionIndex]
        : null;
      var matches = candidate && (
        (item.id && candidate.id === item.id) ||
        normalize(candidate.text) === normalizedText
      );
      if (!matches) {
        var found = template.questions.findIndex(function (q) {
          return (item.id && q.id === item.id) || normalize(q.text) === normalizedText;
        });
        if (found >= 0) questionIndex = found;
      }
    }

    if (questionIndex < 0) questionIndex = 0;

    if (missingTemplate) {
      template = {
        id: item.templateId || "",
        title: item.sourceExam || "",
        questions: [{
          id: item.id,
          text: item.question,
          options: item.options || [],
          correctAnswer: item.correctAnswer,
          explanation: item.explanation
        }]
      };
      var templates = getTemplates().filter(function (tpl) {
        return tpl.id !== template.id;
      });
      templates.push(template);
      writeList("pdf_test_prep_templates", templates);
      sessionStorage.setItem("examsure_pending_collection", JSON.stringify({
        templateId: template.id,
        item: item,
        questionIndex: questionIndex
      }));
    }

    var modal = document.getElementById("reviewCollectionsModal");
    if (modal) modal.classList.remove("open");

    if (missingTemplate) {
      window.location.reload();
      return;
    }

    openExamLog(template, item, questionIndex);
  }

  function tryPendingReview() {
    if (!pendingReview || !pendingReview.ready) return;

    var heading = Array.from(document.querySelectorAll("h3")).find(function (el) {
      return normalize(el.textContent).toLowerCase() === "detailed question review & timings";
    });
    var questionList = heading
      ? (heading.parentElement && heading.parentElement.nextElementSibling && heading.parentElement.nextElementSibling.classList.contains("divide-y")
          ? heading.parentElement.nextElementSibling
          : heading.nextElementSibling)
      : null;
    if (!questionList) return;

    if (highlightQuestion(pendingReview.questionText, pendingReview.questionIndex, questionList)) {
      pendingReview = null;
    }
  }

  function syncVisibility() {
    var dock = document.getElementById("rcBottomDock");
    var button = document.getElementById("reviewCollectionsButton");
    var modal = document.getElementById("reviewCollectionsModal");
    var streak = document.getElementById("dailyStreakBadge");
    var pop = document.getElementById("dailyStreakPopover");
    if (!button || !modal) return;

    var hidden = isExamInProgress();
    if (hidden === lastVisibilityState) return;
    lastVisibilityState = hidden;
    if (dock) dock.hidden = hidden;
    button.hidden = hidden;
    if (streak) streak.hidden = hidden;
    document.body.classList.toggle("rc-dock-active", !hidden);
    if (hidden) {
      modal.classList.remove("open");
      if (pop) pop.classList.remove("open");
    }
  }

  function ensureUI() {
    injectStyles();

    var dock = document.getElementById("rcBottomDock");
    if (!dock) {
      dock = document.createElement("div");
      dock.id = "rcBottomDock";
      dock.setAttribute("role", "region");
      dock.setAttribute("aria-label", "Quick actions bar");
      document.body.appendChild(dock);
    }

    if (!document.getElementById("dailyStreakBadge")) {
      var badge = document.createElement("button");
      badge.type = "button";
      badge.id = "dailyStreakBadge";
      badge.setAttribute("aria-label", "Daily questions and streak");
      dock.appendChild(badge);

      var popover = document.createElement("div");
      popover.id = "dailyStreakPopover";
      popover.setAttribute("role", "dialog");
      popover.setAttribute("aria-label", "Daily progress summary");
      document.body.appendChild(popover);

      badge.addEventListener("click", function (ev) {
        ev.stopPropagation();
        var willOpen = !popover.classList.contains("open");
        if (willOpen) {
          var now = new Date();
          calViewYear = now.getFullYear();
          calViewMonth = now.getMonth();
          calSelectedDayKey = toDayKey(now);
          updateStreakBadge(true);
        }
        popover.classList.toggle("open", willOpen);
      });

      popover.addEventListener("click", function (ev) {
        ev.stopPropagation();
        if (ev.target.closest("#rcCalClose")) {
          popover.classList.remove("open");
          return;
        }
        if (ev.target.closest("#rcCalPrev")) {
          calViewMonth -= 1;
          if (calViewMonth < 0) {
            calViewMonth = 11;
            calViewYear -= 1;
          }
          updateStreakBadge(true);
          return;
        }
        if (ev.target.closest("#rcCalNext")) {
          calViewMonth += 1;
          if (calViewMonth > 11) {
            calViewMonth = 0;
            calViewYear += 1;
          }
          updateStreakBadge(true);
          return;
        }
        var dayBtn = ev.target.closest(".rc-sp-day[data-day]");
        if (dayBtn) {
          calSelectedDayKey = dayBtn.dataset.day;
          updateStreakBadge(true);
        }
      });

      document.addEventListener("click", function (ev) {
        if (!popover.classList.contains("open")) return;
        if (ev.target.closest("#dailyStreakPopover") || ev.target.closest("#dailyStreakBadge")) return;
        popover.classList.remove("open");
      });
    }

    if (!document.getElementById("reviewCollectionsButton")) {
      var button = document.createElement("button");
      button.type = "button";
      button.id = "reviewCollectionsButton";
      button.textContent = "Review Collections";
      dock.appendChild(button);

      var modal = document.createElement("div");
      modal.id = "reviewCollectionsModal";
      modal.innerHTML =
        '<div class="rc-panel" role="dialog" aria-modal="true" aria-label="Review question collections">' +
        '<div class="rc-header"><h2>Overall Question Collections</h2><button type="button" class="rc-close" aria-label="Close">&times;</button></div>' +
        '<div class="rc-tabs">' +
        '<div class="rc-tabs-group">' +
        '<button type="button" class="rc-tab active" data-tab="incorrect">Incorrect Questions</button>' +
        '<button type="button" class="rc-tab" data-tab="marked">Marked Questions</button>' +
        "</div>" +
        '<button type="button" class="rc-print-btn" id="rcPrintSheetBtn">Print Sheet</button>' +
        "</div>" +
        '<div class="rc-list" id="reviewCollectionsList"></div>' +
        "</div>";
      document.body.appendChild(modal);

      button.addEventListener("click", function () {
        renderList();
        modal.classList.add("open");
      });

      modal.querySelector("#rcPrintSheetBtn").addEventListener("click", function () {
        openPrintSheet();
      });

      modal.querySelector(".rc-close").addEventListener("click", function () {
        modal.classList.remove("open");
      });

      modal.addEventListener("click", function (event) {
        if (event.target === modal) modal.classList.remove("open");
      });

      modal.querySelectorAll(".rc-tab").forEach(function (tab) {
        tab.addEventListener("click", function () {
          activeTab = tab.dataset.tab;
          renderList();
        });
      });

      var listEl = modal.querySelector(".rc-list");
      listEl.addEventListener("click", function (event) {
        var key = activeTab === "incorrect" ? KEYS.incorrect : KEYS.marked;
        var copyBtn = event.target.closest(".rc-copy");
        if (copyBtn) {
          event.stopPropagation();
          var targetItem = readList(key)[Number(copyBtn.dataset.index)];
          if (targetItem) copyTextToClipboard(formatExplainPrompt(targetItem), copyBtn);
          return;
        }
        var removeBtn = event.target.closest(".rc-remove");
        if (removeBtn) {
          var items = readList(key);
          items.splice(Number(removeBtn.dataset.index), 1);
          writeList(key, items);
          renderList();
          return;
        }
        var card = event.target.closest(".rc-card");
        if (!card) return;
        openCollectionItem(readList(key)[Number(card.dataset.index)]);
      });

      listEl.addEventListener("keydown", function (event) {
        if (event.key !== "Enter" && event.key !== " ") return;
        var card = event.target.closest(".rc-card");
        if (!card) return;
        event.preventDefault();
        var key = activeTab === "incorrect" ? KEYS.incorrect : KEYS.marked;
        openCollectionItem(readList(key)[Number(card.dataset.index)]);
      });
    }

    updateStreakBadge();
    injectReviewCopyButtons();
    syncVisibility();
  }

  document.addEventListener("keydown", function (event) {
    if (event.key !== "Escape") return;
    var modal = document.getElementById("reviewCollectionsModal");
    if (modal && modal.classList.contains("open")) {
      modal.classList.remove("open");
    }
    var pop = document.getElementById("dailyStreakPopover");
    if (pop && pop.classList.contains("open")) {
      pop.classList.remove("open");
    }
  });

  document.addEventListener("click", function (event) {
    var btn = event.target.closest("button");
    if (!btn || btn.disabled || !isExamInProgress()) return;

    var text = normalize(btn.textContent);

    if (/^[A-D]/.test(text)) {
      var current = getCurrentQuestion();
      if (!current.templateQuestion || !current.questionText) return;
      var answerIndex = text.charAt(0).toUpperCase().charCodeAt(0) - 65;
      var option = current.templateQuestion.options[answerIndex];
      selections[current.examTitle + "::" + current.questionText] = option !== undefined ? option : text.slice(1).trim();
    } else if (/^Clear answer$/i.test(text)) {
      var cleared = getCurrentQuestion();
      delete selections[cleared.examTitle + "::" + cleared.questionText];
    } else if (/Flag(?:ged)? for Review|Remove Flag/i.test(text)) {
      var flagged = getCurrentQuestion();
      if (!flagged.templateQuestion || !flagged.questionText) return;
      var record = buildRecord(flagged, selections[flagged.examTitle + "::" + flagged.questionText] || "");
      if (/Flagged for Review|Remove Flag/i.test(text)) {
        removeQuestion(KEYS.marked, record);
      } else {
        upsertQuestion(KEYS.marked, record);
      }
    } else if (/Yes, Submit Exam/i.test(text)) {
      var examTitle = getCurrentExamTitle();
      window.setTimeout(function () {
        saveIncorrectForExam(examTitle);
        updateStreakBadge();
      }, 150);
    }
  }, true);

  var observer = new MutationObserver(function () {
    ensureUI();
    tryPendingReview();
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
  window.setInterval(tryPendingReview, 250);

  var restoredRaw = sessionStorage.getItem("examsure_pending_collection");
  if (restoredRaw) {
    sessionStorage.removeItem("examsure_pending_collection");
    try {
      var restored = JSON.parse(restoredRaw);
      var restoredTemplate = getTemplates().find(function (tpl) {
        return tpl.id === restored.templateId;
      });
      if (restoredTemplate) {
        window.setTimeout(function () {
          openExamLog(restoredTemplate, restored.item, restored.questionIndex);
        }, 350);
      }
    } catch (err) {
      console.error("Failed to restore pending review navigation:", err);
    }
  }

  ensureUI();
})();
