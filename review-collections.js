(function () {
  "use strict";

  var KEYS = {
    incorrect: "examsure_overall_incorrect_questions",
    marked: "examsure_overall_marked_questions",
    prompts: "examsure_saved_prompts",
    sheets: "examsure_printable_sheets"
  };

  var selections = {};
  var activeTab = "incorrect";
  var activeSheetCatId = "";
  var editingPromptId = "";
  var promptSearch = "";
  var sheetPickerItem = null;
  var pendingReview = null;
  var navTimer = null;
  var rowTimer = null;
  var lastVisibilityState = null;
  var lastStreakSignature = "";
  var calViewYear = new Date().getFullYear();
  var calViewMonth = new Date().getMonth();
  var calSelectedDayKey = "";
  var toastTimer = null;
  var isEnsuringUI = false;
  var lastSheetCountText = "";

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
      ".rc-dock-actions{display:flex;align-items:center;gap:8px;flex-wrap:nowrap}",
      ".rc-dock-btn{position:static;border:1px solid #cbd5e1;border-radius:999px;padding:9px 14px;background:#fff;color:#1e293b;font-size:12.5px;font-weight:800;box-shadow:0 3px 10px rgba(15,23,42,.06);cursor:pointer;white-space:nowrap;pointer-events:auto;display:inline-flex;align-items:center;gap:6px;transition:transform .14s ease,border-color .14s ease,background .14s ease}",
      ".rc-dock-btn:hover{transform:translateY(-1px);border-color:#a5b4fc;background:#eef2ff;color:#4338ca}",
      ".rc-dock-count{display:inline-flex;align-items:center;justify-content:center;min-width:18px;height:18px;padding:0 5px;border-radius:999px;background:#4f46e5;color:#fff;font-size:10.5px;font-weight:900;line-height:1}",
      "#rcBottomDock[hidden]{display:none!important}",
      "body.rc-dock-active{padding-bottom:76px!important}",
      "#reviewCollectionsModal{position:fixed;inset:0;z-index:10002;background:rgba(15,23,42,.45);display:none;align-items:center;justify-content:center;padding:20px}",
      "#reviewCollectionsModal.open{display:flex}",
      ".rc-panel{width:min(860px,100%);max-height:86vh;overflow:hidden;display:flex;flex-direction:column;background:#fff;border-radius:18px;box-shadow:0 24px 70px rgba(15,23,42,.28)}",
      ".rc-header{display:flex;align-items:center;justify-content:space-between;padding:16px 20px;border-bottom:1px solid #e2e8f0;flex-shrink:0}",
      ".rc-header h2{margin:0;color:#0f172a;font-size:19px}",
      ".rc-close{border:0;background:#e2e8f0;color:#1e293b;width:34px;height:34px;border-radius:50%;cursor:pointer;font-size:18px;display:inline-flex;align-items:center;justify-content:center}",
      ".rc-tabs{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:11px 20px;border-bottom:1px solid #e2e8f0;flex-wrap:wrap;flex-shrink:0}",
      ".rc-tabs-group{display:flex;gap:6px;flex-wrap:wrap}",
      ".rc-header-actions{display:flex;gap:6px;align-items:center;flex-wrap:wrap}",
      ".rc-print-btn{border:1px solid #c7d2fe;background:#eef2ff;color:#4338ca;border-radius:9px;padding:8px 12px;font-weight:800;font-size:12.5px;cursor:pointer;display:inline-flex;align-items:center;gap:6px;transition:background .15s,border-color .15s}",
      ".rc-print-btn:hover{background:#e0e7ff;border-color:#a5b4fc}",
      ".rc-print-btn:disabled{opacity:.45;cursor:not-allowed}",
      ".rc-tab{border:0;border-radius:9px;padding:8px 12px;background:#f1f5f9;color:#475569;font-size:12.5px;font-weight:800;cursor:pointer;white-space:nowrap}",
      ".rc-tab.active{background:#4f46e5;color:#fff}",
      ".rc-list{padding:16px 20px;overflow:auto;flex:1;min-height:180px}",
      ".rc-empty{text-align:center;padding:34px 16px;color:#64748b;font-size:13.5px;font-weight:600}",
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
      ".rc-review-copy-wrap{margin-top:10px;display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap}",
      ".bg-emerald-600{background-color:#059669!important}",
      ".border-emerald-600{border-color:#059669!important}",
      ".bg-rose-600{background-color:#e11d48!important}",
      ".border-rose-600{border-color:#e11d48!important}",
      ".bg-slate-700{background-color:#334155!important}",
      ".border-slate-700{border-color:#334155!important}",
      ".bg-amber-500{background-color:#f59e0b!important}",
      ".border-amber-500{border-color:#f59e0b!important}",
      ".rc-sheet-btn{border:1px solid #c7d2fe;background:#eef2ff;color:#4338ca;border-radius:8px;padding:6px 9px;cursor:pointer;font-weight:700;font-size:12px;height:fit-content;white-space:nowrap;transition:background .15s,color .15s,border-color .15s}",
      ".rc-sheet-btn:hover{background:#e0e7ff;border-color:#818cf8}",
      ".rc-sheet-btn.in-sheet{background:#dcfce7;border-color:#86efac;color:#15803d}",
      ".rc-prompt-toolbar{margin-top:8px;padding:9px 11px;border:1px solid #e2e8f0;border-radius:10px;background:#f8fafc;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}",
      ".rc-prompt-toolbar-left{display:flex;align-items:center;gap:8px;flex-wrap:wrap;flex:1;min-width:200px}",
      ".rc-prompt-toolbar select{flex:1;min-width:170px;max-width:340px;border:1px solid #cbd5e1;background:#fff;color:#0f172a;border-radius:8px;padding:6px 9px;font-size:12.5px;font-weight:600;outline:none}",
      ".rc-prompt-toolbar select:focus{border-color:#6366f1}",
      ".rc-btn-primary{border:0;background:#4f46e5;color:#fff;border-radius:8px;padding:7px 12px;font-size:12.5px;font-weight:800;cursor:pointer;white-space:nowrap;transition:background .15s}",
      ".rc-btn-primary:hover{background:#4338ca}",
      ".rc-btn-primary:disabled{opacity:.5;cursor:not-allowed}",
      ".rc-btn-secondary{border:1px solid #cbd5e1;background:#fff;color:#334155;border-radius:8px;padding:6px 11px;font-size:12.5px;font-weight:700;cursor:pointer;white-space:nowrap;transition:background .15s,border-color .15s}",
      ".rc-btn-secondary:hover{background:#f1f5f9;border-color:#94a3b8}",
      ".rc-form-box{border:1px solid #e2e8f0;background:#f8fafc;border-radius:12px;padding:12px 14px;margin-bottom:14px}",
      ".rc-form-box h4{margin:0 0 8px;font-size:13.5px;font-weight:800;color:#0f172a}",
      ".rc-input,.rc-textarea,.rc-select{width:100%;box-sizing:border-box;border:1px solid #cbd5e1;background:#fff;color:#0f172a;border-radius:8px;padding:8px 10px;font-size:13px;font-family:inherit;outline:none}",
      ".rc-input:focus,.rc-textarea:focus,.rc-select:focus{border-color:#6366f1;box-shadow:0 0 0 3px rgba(99,102,241,.14)}",
      ".rc-textarea{resize:vertical;min-height:74px;margin-top:8px}",
      ".rc-form-row{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:9px;flex-wrap:wrap}",
      ".rc-prompt-card{border:1px solid #e2e8f0;border-radius:12px;padding:12px 14px;margin-bottom:10px;background:#fff}",
      ".rc-prompt-card-head{display:flex;justify-content:space-between;align-items:flex-start;gap:10px}",
      ".rc-prompt-card h3{margin:0;font-size:14.5px;color:#0f172a}",
      ".rc-prompt-meta{font-size:11.5px;color:#64748b;margin-top:2px}",
      ".rc-prompt-body{margin-top:8px;padding:8px 10px;border-radius:8px;background:#f8fafc;border:1px solid #e2e8f0;font-size:12.5px;color:#334155;white-space:pre-wrap;word-break:break-word;max-height:110px;overflow:auto}",
      ".rc-cat-bar{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:12px;padding-bottom:10px;border-bottom:1px solid #e2e8f0}",
      ".rc-cat-pill{border:1px solid #cbd5e1;background:#fff;color:#334155;border-radius:999px;padding:5px 11px;font-size:12px;font-weight:800;cursor:pointer;display:inline-flex;align-items:center;gap:5px}",
      ".rc-cat-pill.active{background:#0f172a;border-color:#0f172a;color:#fff}",
      ".rc-cat-pill .rc-cat-num{opacity:.75;font-weight:700}",
      ".rc-cat-actions{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:12px}",
      ".rc-cat-new{display:flex;gap:6px;align-items:center;flex:1;min-width:200px}",
      ".rc-cat-new .rc-input{padding:6px 10px;font-size:12.5px;max-width:240px}",
      ".rc-note-box{margin-top:8px;padding-top:8px;border-top:1px dashed #cbd5e1}",
      ".rc-note-label{display:flex;justify-content:space-between;align-items:center;font-size:11.5px;font-weight:700;color:#475569;margin-bottom:4px}",
      ".rc-note-input{width:100%;box-sizing:border-box;border:1px solid #cbd5e1;background:#f8fafc;color:#0f172a;border-radius:7px;padding:6px 8px;font-size:12.5px;font-family:inherit;resize:vertical;min-height:42px}",
      ".rc-note-input:focus{border-color:#6366f1;background:#fff;outline:none}",
      "#rcSheetPickerModal{position:fixed;inset:0;z-index:10004;background:rgba(15,23,42,.5);display:none;align-items:center;justify-content:center;padding:18px}",
      "#rcSheetPickerModal.open{display:flex}",
      ".rc-picker-panel{width:min(460px,100%);max-height:84vh;overflow:auto;background:#fff;border-radius:16px;box-shadow:0 24px 64px rgba(15,23,42,.3);padding:18px 20px;color:#0f172a}",
      ".rc-picker-head{display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:10px}",
      ".rc-picker-head h3{margin:0;font-size:16.5px;font-weight:800}",
      ".rc-picker-q{font-size:12.5px;color:#475569;background:#f8fafc;border:1px solid #e2e8f0;border-radius:9px;padding:8px 10px;margin-bottom:12px;max-height:76px;overflow:auto}",
      ".rc-picker-cat{display:flex;align-items:center;justify-content:space-between;gap:8px;border:1px solid #e2e8f0;border-radius:10px;padding:8px 11px;margin-bottom:7px;cursor:pointer;transition:border-color .14s,background .14s}",
      ".rc-picker-cat:hover{border-color:#a5b4fc;background:#fafaff}",
      ".rc-picker-cat.checked{border-color:#86efac;background:#f0fdf4}",
      ".rc-picker-cat-left{display:flex;align-items:center;gap:8px;font-size:13px;font-weight:700;color:#0f172a}",
      ".rc-picker-cat-right{font-size:11.5px;font-weight:700;color:#64748b}",
      ".rc-picker-cat.checked .rc-picker-cat-right{color:#15803d}",
      "#rcToast{position:fixed;left:50%;bottom:80px;transform:translateX(-50%) translateY(10px);z-index:10010;background:#0f172a;color:#fff;padding:9px 16px;border-radius:999px;font-size:12.5px;font-weight:700;box-shadow:0 10px 28px rgba(15,23,42,.28);opacity:0;pointer-events:none;transition:opacity .18s ease,transform .18s ease}",
      "#rcToast.show{opacity:1;transform:translateX(-50%) translateY(0)}",
      "html.dark #rcBottomDock{background:rgba(15,23,42,.92);border-top-color:#263244}",
      "html.dark .rc-dock-btn{background:#1e293b;border-color:#334155;color:#f1f5f9}",
      "html.dark .rc-dock-btn:hover{background:#312e81;border-color:#6366f1;color:#e0e7ff}",
      "html.dark .rc-panel,html.dark .rc-picker-panel{background:#111827;color:#f1f5f9;border:1px solid #263244}",
      "html.dark .rc-header,html.dark .rc-tabs,html.dark .rc-cat-bar{border-color:#263244}",
      "html.dark .rc-header h2,html.dark .rc-card h3,html.dark .rc-prompt-card h3,html.dark .rc-form-box h4,html.dark .rc-picker-cat-left{color:#f1f5f9}",
      "html.dark .rc-card,html.dark .rc-prompt-card,html.dark .rc-picker-cat{background:#0f172a;border-color:#263244}",
      "html.dark .rc-card:hover,html.dark .rc-picker-cat:hover{border-color:#6366f1;background:#1e1b4b}",
      "html.dark .rc-picker-cat.checked{background:#052e16;border-color:#15803d}",
      "html.dark .rc-form-box,html.dark .rc-prompt-body,html.dark .rc-prompt-toolbar,html.dark .rc-picker-q{background:#1e293b;border-color:#334155;color:#e2e8f0}",
      "html.dark .rc-tab{background:#1e293b;color:#cbd5e1}",
      "html.dark .rc-tab.active{background:#4f46e5;color:#fff}",
      "html.dark .rc-cat-pill{background:#1e293b;border-color:#334155;color:#e2e8f0}",
      "html.dark .rc-cat-pill.active{background:#4f46e5;border-color:#4f46e5;color:#fff}",
      "html.dark .rc-copy,html.dark .rc-btn-secondary{background:#1e293b;border-color:#334155;color:#e2e8f0}",
      "html.dark .rc-sheet-btn{background:#1e1b4b;border-color:#4338ca;color:#c7d2fe}",
      "html.dark .rc-sheet-btn.in-sheet{background:#052e16;border-color:#15803d;color:#86efac}",
      "html.dark .rc-note-input,html.dark .rc-input,html.dark .rc-textarea,html.dark .rc-select{background:#0f172a;border-color:#334155;color:#f1f5f9}",
      "html.dark .rc-answer,html.dark .rc-note-label{color:#cbd5e1}",
      "html.dark .rc-close{background:#334155;color:#f1f5f9}",
      "html.dark #dailyStreakPopover{background:#111827;border-color:#263244;color:#f1f5f9}",
      "html.dark #dailyStreakBadge{background:linear-gradient(135deg,#1e293b 0%,#064e3b 100%);border-color:#334155;color:#f1f5f9}",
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
      "#rcFloatingBackBtn{position:fixed;top:14px;left:16px;z-index:10001;display:inline-flex;align-items:center;gap:6px;border:1px solid #cbd5e1;border-radius:999px;padding:8px 14px;background:rgba(255,255,255,.94);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);color:#0f172a;font-size:12.5px;font-weight:800;box-shadow:0 6px 20px rgba(15,23,42,.12);cursor:pointer;white-space:nowrap;transition:transform .14s ease,border-color .14s ease,background .14s ease,box-shadow .14s ease}",
      "#rcFloatingBackBtn:hover{transform:translateY(-1px);border-color:#818cf8;background:#eef2ff;color:#4338ca;box-shadow:0 8px 24px rgba(79,70,229,.18)}",
      "#rcFloatingBackBtn[hidden]{display:none!important}",
      "html.dark #rcFloatingBackBtn{background:rgba(15,23,42,.92);border-color:#334155;color:#f1f5f9;box-shadow:0 6px 20px rgba(0,0,0,.35)}",
      "html.dark #rcFloatingBackBtn:hover{background:#312e81;border-color:#6366f1;color:#e0e7ff}",
      "@media (max-width:640px){#rcBottomDock{padding:8px 10px;gap:6px}#dailyStreakBadge,#reviewCollectionsButton,.rc-dock-btn{font-size:11.5px;padding:7px 10px}.rc-mini-week{display:none}#dailyStreakPopover{left:12px;bottom:64px;width:calc(100vw - 24px)}#rcFloatingBackBtn{top:10px;left:10px;padding:7px 11px;font-size:12px}}"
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
        ? '<div class="ps-note"><strong>Note:</strong> <div style="margin-top:3px">' + (window.formatMathHtml ? window.formatMathHtml(item.explanation) : escapeHtml(window.cleanMathText ? window.cleanMathText(item.explanation) : item.explanation)) + "</div></div>"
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
      "@page{margin:12mm 12mm 16mm 12mm}",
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
      ".ps-footer{margin-top:18px;padding-top:8px;border-top:1px solid #e2e8f0;text-align:center;font-size:10.5px;font-weight:700;color:#64748b;letter-spacing:.02em;background:#fff}",
      "@media (max-width:680px){.ps-grid{column-count:1}}",
      "@media print{body{background:#fff;padding:0}.ps-toolbar{display:none!important}.ps-sheet{border:0;border-radius:0;padding:0 0 10mm;max-width:none}.ps-card{border-color:#94a3b8}.ps-footer{position:fixed;left:0;right:0;bottom:0;margin:0;padding:5px 0 0;border-top:1px solid #cbd5e1;font-size:9.5px;color:#475569;background:#fff}}",
      "</style></head><body>",
      '<div class="ps-toolbar"><div style="font-weight:700;font-size:14px">Print-Ready Revision Sheet &bull; ' + items.length + " question" + (items.length === 1 ? "" : "s") + '</div><div><button class="ps-btn-print" onclick="window.print()">Print / Save as PDF</button><button class="ps-btn-close" onclick="window.close()">Close</button></div></div>',
      '<div class="ps-sheet">',
      '<div class="ps-header"><div><h1>' + escapeHtml(title) + '</h1><div style="font-size:12px;color:#475569;margin-top:2px">Examsure Revision Sheet</div></div><div class="ps-meta">' + escapeHtml(user) + "<br>" + escapeHtml(dateStr) + " &bull; " + items.length + " Qs</div></div>",
      '<div class="ps-grid">' + cardsHtml + "</div>",
      '<div class="ps-footer">Examsure by Alekh Singh</div>',
      "</div></body></html>"
    ].join("");
  }

  function showToast(message) {
    var toast = document.getElementById("rcToast");
    if (!toast) {
      toast = document.createElement("div");
      toast.id = "rcToast";
      toast.setAttribute("role", "status");
      toast.setAttribute("aria-live", "polite");
      document.body.appendChild(toast);
    }
    toast.textContent = message;
    toast.classList.add("show");
    if (toastTimer) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () {
      toast.classList.remove("show");
    }, 2200);
  }

  function genId(prefix) {
    return prefix + "_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7);
  }

  function readPrompts() {
    return readList(KEYS.prompts);
  }

  function writePrompts(items) {
    writeList(KEYS.prompts, items);
  }

  function savePromptRecord(title, text, editId) {
    var cleanText = String(text || "").trim();
    if (!cleanText) return null;
    var cleanTitle = String(title || "").trim() || cleanText.slice(0, 40) + (cleanText.length > 40 ? "..." : "");
    var list = readPrompts();
    var now = new Date().toISOString();

    if (editId) {
      var found = list.find(function (p) { return p.id === editId; });
      if (found) {
        found.title = cleanTitle;
        found.text = cleanText;
        found.updatedAt = now;
        writePrompts(list);
        return found;
      }
    }

    var record = {
      id: genId("prompt"),
      title: cleanTitle,
      text: cleanText,
      createdAt: now,
      updatedAt: now
    };
    list.unshift(record);
    writePrompts(list);
    return record;
  }

  function deletePromptRecord(id) {
    writePrompts(readPrompts().filter(function (p) { return p.id !== id; }));
  }

  function findGeneratorPromptTextarea() {
    var areas = Array.from(document.querySelectorAll("textarea"));
    return areas.find(function (ta) {
      if (ta.closest("#reviewCollectionsModal") || ta.closest("#rcSheetPickerModal")) return false;
      var ph = (ta.getAttribute("placeholder") || "").toLowerCase();
      return ph.indexOf("focus only on the math formulas") >= 0 || ph.indexOf("university standard physics") >= 0;
    }) || null;
  }

  function setReactTextareaValue(textarea, value) {
    if (!textarea) return;
    var proto = window.HTMLTextAreaElement && window.HTMLTextAreaElement.prototype;
    var setter = proto ? Object.getOwnPropertyDescriptor(proto, "value").set : null;
    if (setter) {
      setter.call(textarea, value);
    } else {
      textarea.value = value;
    }
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    textarea.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function populatePromptSelect(selectEl) {
    if (!selectEl) return;
    var prompts = readPrompts();
    var html = '<option value="">Use Saved Prompt (' + prompts.length + ')</option>';
    prompts.forEach(function (p) {
      html += '<option value="' + escapeHtml(p.id) + '">' + escapeHtml(p.title) + "</option>";
    });
    selectEl.innerHTML = html;
  }

  function injectPromptToolbar() {
    var ta = findGeneratorPromptTextarea();
    if (!ta) return;

    var existing = ta.parentElement && ta.parentElement.querySelector(".rc-prompt-toolbar");
    if (existing) {
      var existingSelect = existing.querySelector("select");
      var prompts = readPrompts();
      var sig = prompts.map(function (p) { return p.id + ":" + p.title; }).join("|");
      if (existing.dataset.sig !== sig) {
        populatePromptSelect(existingSelect);
        existing.dataset.sig = sig;
      }
      return;
    }

    var bar = document.createElement("div");
    bar.className = "rc-prompt-toolbar";
    bar.innerHTML =
      '<div class="rc-prompt-toolbar-left">' +
      '<select aria-label="Choose a saved prompt"></select>' +
      '<button type="button" class="rc-btn-secondary" data-action="manage">Manage</button>' +
      "</div>" +
      '<button type="button" class="rc-btn-primary" data-action="save">Save Prompt</button>';

    var selectEl = bar.querySelector("select");
    populatePromptSelect(selectEl);
    bar.dataset.sig = readPrompts().map(function (p) { return p.id + ":" + p.title; }).join("|");

    selectEl.addEventListener("change", function () {
      var id = selectEl.value;
      if (!id) return;
      var prompt = readPrompts().find(function (p) { return p.id === id; });
      if (prompt) {
        setReactTextareaValue(ta, prompt.text);
        showToast("Loaded prompt: " + prompt.title);
      }
      selectEl.value = "";
    });

    bar.querySelector('[data-action="save"]').addEventListener("click", function () {
      var text = (ta.value || "").trim();
      if (!text) {
        showToast("Type a prompt first to save it.");
        ta.focus();
        return;
      }
      var suggested = text.slice(0, 36).trim();
      var title = window.prompt("Name this saved prompt:", suggested);
      if (title === null) return;
      var saved = savePromptRecord(title, text);
      if (saved) {
        populatePromptSelect(selectEl);
        bar.dataset.sig = readPrompts().map(function (p) { return p.id + ":" + p.title; }).join("|");
        showToast("Saved prompt: " + saved.title);
      }
    });

    bar.querySelector('[data-action="manage"]').addEventListener("click", function () {
      activeTab = "prompts";
      var modal = document.getElementById("reviewCollectionsModal");
      if (modal) {
        renderList();
        modal.classList.add("open");
      }
    });

    if (ta.nextSibling) {
      ta.parentElement.insertBefore(bar, ta.nextSibling);
    } else {
      ta.parentElement.appendChild(bar);
    }
  }

  function readSheetStore() {
    var raw = localStorage.getItem(KEYS.sheets);
    var parsed = null;
    if (raw) {
      try {
        parsed = JSON.parse(raw);
      } catch (err) {
        console.error("Failed to read " + KEYS.sheets + ":", err);
      }
    }
    if (!parsed || !Array.isArray(parsed.categories) || !parsed.categories.length) {
      parsed = {
        categories: [{
          id: "cat_general",
          name: "General Revision",
          createdAt: new Date().toISOString(),
          items: []
        }],
        lastCategoryId: "cat_general"
      };
    }
    return parsed;
  }

  function writeSheetStore(store) {
    localStorage.setItem(KEYS.sheets, JSON.stringify(store));
    updateSheetDockCount();
  }

  function getQuestionKey(item) {
    return normalize(item.sourceExam || "").toLowerCase() + "::" + normalize(item.question || "").toLowerCase();
  }

  function getTotalSheetItems() {
    var store = readSheetStore();
    return store.categories.reduce(function (sum, cat) {
      return sum + (Array.isArray(cat.items) ? cat.items.length : 0);
    }, 0);
  }

  function getCategoriesForQuestion(item) {
    var key = getQuestionKey(item);
    return readSheetStore().categories.filter(function (cat) {
      return Array.isArray(cat.items) && cat.items.some(function (q) { return getQuestionKey(q) === key; });
    });
  }

  function addQuestionToCategory(catId, item, note) {
    var store = readSheetStore();
    var cat = store.categories.find(function (c) { return c.id === catId; });
    if (!cat) return false;
    if (!Array.isArray(cat.items)) cat.items = [];
    var key = getQuestionKey(item);
    var existing = cat.items.find(function (q) { return getQuestionKey(q) === key; });
    if (existing) {
      if (typeof note === "string") existing.note = note;
      existing.updatedAt = new Date().toISOString();
    } else {
      cat.items.push({
        id: item.id || genId("q"),
        templateId: item.templateId || "",
        questionIndex: Number.isInteger(item.questionIndex) ? item.questionIndex : -1,
        sourceExam: item.sourceExam || "",
        question: item.question || "",
        options: Array.isArray(item.options) ? item.options.slice() : [],
        correctAnswer: item.correctAnswer || "",
        selectedAnswer: item.selectedAnswer || "",
        explanation: item.explanation || "",
        note: typeof note === "string" ? note : "",
        addedAt: new Date().toISOString()
      });
    }
    store.lastCategoryId = cat.id;
    writeSheetStore(store);
    return true;
  }

  function removeQuestionFromCategory(catId, item) {
    var store = readSheetStore();
    var cat = store.categories.find(function (c) { return c.id === catId; });
    if (!cat || !Array.isArray(cat.items)) return false;
    var key = getQuestionKey(item);
    cat.items = cat.items.filter(function (q) { return getQuestionKey(q) !== key; });
    writeSheetStore(store);
    return true;
  }

  function updateQuestionNoteEverywhere(item, note) {
    if (!item) return 0;
    var store = readSheetStore();
    var qKey = getQuestionKey(item);
    var updated = 0;
    store.categories.forEach(function (cat) {
      if (!Array.isArray(cat.items)) return;
      cat.items.forEach(function (q) {
        if (getQuestionKey(q) === qKey) {
          q.note = note;
          updated += 1;
        }
      });
    });
    if (updated > 0) writeSheetStore(store);
    return updated;
  }

  function updateQuestionNoteInCategory(catId, index, note) {
    var store = readSheetStore();
    var cat = store.categories.find(function (c) { return c.id === catId; });
    if (!cat || !Array.isArray(cat.items) || !cat.items[index]) return;
    cat.items[index].note = note;
    writeSheetStore(store);
  }

  function createSheetCategory(name) {
    var clean = String(name || "").trim();
    if (!clean) return null;
    var store = readSheetStore();
    var dup = store.categories.find(function (c) { return c.name.toLowerCase() === clean.toLowerCase(); });
    if (dup) return dup;
    var cat = {
      id: genId("cat"),
      name: clean,
      createdAt: new Date().toISOString(),
      items: []
    };
    store.categories.push(cat);
    store.lastCategoryId = cat.id;
    writeSheetStore(store);
    return cat;
  }

  function renameSheetCategory(catId, newName) {
    var clean = String(newName || "").trim();
    if (!clean) return false;
    var store = readSheetStore();
    var cat = store.categories.find(function (c) { return c.id === catId; });
    if (!cat) return false;
    cat.name = clean;
    writeSheetStore(store);
    return true;
  }

  function deleteSheetCategory(catId) {
    var store = readSheetStore();
    if (store.categories.length <= 1) return false;
    store.categories = store.categories.filter(function (c) { return c.id !== catId; });
    if (store.lastCategoryId === catId) {
      store.lastCategoryId = store.categories[0].id;
    }
    writeSheetStore(store);
    return true;
  }

  function updateSheetDockCount() {
    var el = document.getElementById("rcSheetDockCount");
    if (!el) return;
    var total = getTotalSheetItems();
    var text = String(total);
    if (el.textContent !== text || lastSheetCountText !== text) {
      el.textContent = text;
      lastSheetCountText = text;
    }
    var shouldHide = total <= 0;
    if (el.hidden !== shouldHide) {
      el.hidden = shouldHide;
    }
  }

  function refreshSheetButtonLabels() {
    document.querySelectorAll(".rc-review-sheet-btn").forEach(function (btn) {
      var item = btn._rcItem;
      if (!item) return;
      var cats = getCategoriesForQuestion(item);
      var nextText = cats.length ? ("In Sheet (" + cats.length + ")") : "+ Printable Sheet";
      var hasClass = cats.length > 0;
      if (btn.classList.contains("in-sheet") !== hasClass) {
        btn.classList.toggle("in-sheet", hasClass);
      }
      if (btn.textContent !== nextText) {
        btn.textContent = nextText;
      }
    });
  }

  function renderSheetPicker() {
    var modal = document.getElementById("rcSheetPickerModal");
    if (!modal || !sheetPickerItem) return;
    var store = readSheetStore();
    var qEl = modal.querySelector(".rc-picker-q");
    var catsEl = modal.querySelector("#rcPickerCats");
    var noteEl = modal.querySelector("#rcPickerNote");

    qEl.textContent = sheetPickerItem.question || "";

    var qKey = getQuestionKey(sheetPickerItem);
    if (!noteEl.dataset.filledFor || noteEl.dataset.filledFor !== qKey) {
      var existingNote = "";
      for (var i = 0; i < store.categories.length; i++) {
        var found = (store.categories[i].items || []).find(function (q) { return getQuestionKey(q) === qKey; });
        if (found && found.note) {
          existingNote = found.note;
          break;
        }
      }
      noteEl.value = existingNote;
      noteEl.dataset.filledFor = qKey;
    }

    catsEl.innerHTML = store.categories.map(function (cat) {
      var inCat = Array.isArray(cat.items) && cat.items.some(function (q) { return getQuestionKey(q) === qKey; });
      return (
        '<div class="rc-picker-cat' + (inCat ? " checked" : "") + '" data-cat-id="' + escapeHtml(cat.id) + '" role="button" tabindex="0">' +
        '<div class="rc-picker-cat-left"><span>' + (inCat ? "✓" : "+") + "</span><span>" + escapeHtml(cat.name) + "</span></div>" +
        '<div class="rc-picker-cat-right">' + (inCat ? "Added • Click to remove" : (cat.items ? cat.items.length : 0) + " Qs") + "</div>" +
        "</div>"
      );
    }).join("");
  }

  function openSheetPicker(item) {
    if (!item) return;
    sheetPickerItem = item;
    var modal = document.getElementById("rcSheetPickerModal");
    if (!modal) return;
    var noteEl = modal.querySelector("#rcPickerNote");
    if (noteEl) noteEl.dataset.filledFor = "";
    renderSheetPicker();
    modal.classList.add("open");
  }

  function buildCustomPrintSheetHtml(title, categoriesData) {
    var user = String(localStorage.getItem("pdf_test_prep_current_user") || "Guest User");
    var dateStr = new Date().toLocaleDateString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric"
    });
    var totalQuestions = categoriesData.reduce(function (sum, c) {
      return sum + (Array.isArray(c.items) ? c.items.length : 0);
    }, 0);

    var sectionsHtml = categoriesData.map(function (cat) {
      if (!cat.items || !cat.items.length) return "";
      var cardsHtml = cat.items.map(function (item, i) {
        var optionsHtml = "";
        if (Array.isArray(item.options) && item.options.length) {
          optionsHtml = '<div class="ps-opts">' + item.options.map(function (opt, idx) {
            return "<span>" + String.fromCharCode(65 + idx) + ") " + escapeHtml(opt) + "</span>";
          }).join("") + "</div>";
        }
        var wrongHtml = item.selectedAnswer && item.selectedAnswer !== item.correctAnswer
          ? '<div class="ps-wrong">Your answer: ' + escapeHtml(item.selectedAnswer) + "</div>"
          : "";
        var explainHtml = item.explanation
          ? '<div class="ps-note"><strong>Explanation:</strong> <div style="margin-top:3px">' + (window.formatMathHtml ? window.formatMathHtml(item.explanation) : escapeHtml(window.cleanMathText ? window.cleanMathText(item.explanation) : item.explanation)) + "</div></div>"
          : "";
        var myNoteHtml = item.note
          ? '<div class="ps-mynote"><strong>My Note:</strong> ' + escapeHtml(item.note) + "</div>"
          : "";

        return (
          '<article class="ps-card">' +
          '<div class="ps-qhead"><span class="ps-num">Q' + (i + 1) + '</span><span class="ps-src">' + escapeHtml(item.sourceExam || "") + "</span></div>" +
          '<div class="ps-qtext">' + escapeHtml(item.question || "") + "</div>" +
          optionsHtml +
          wrongHtml +
          (item.correctAnswer ? '<div class="ps-correct">Answer: ' + escapeHtml(item.correctAnswer) + "</div>" : "") +
          explainHtml +
          myNoteHtml +
          "</article>"
        );
      }).join("");

      return (
        '<section class="ps-section">' +
        (categoriesData.length > 1 ? '<h2 class="ps-cat-heading">' + escapeHtml(cat.name) + " (" + cat.items.length + ")</h2>" : "") +
        '<div class="ps-grid">' + cardsHtml + "</div>" +
        "</section>"
      );
    }).join("");

    return [
      "<!doctype html><html lang='en'><head><meta charset='UTF-8'><title>" + escapeHtml(title) + "</title>",
      "<style>",
      "@page{margin:12mm 12mm 16mm 12mm}",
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
      ".ps-section{margin-bottom:20px}",
      ".ps-cat-heading{font-size:14px;font-weight:800;color:#4338ca;border-bottom:1px solid #c7d2fe;padding-bottom:4px;margin:0 0 10px;break-after:avoid}",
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
      ".ps-mynote{font-size:11px;color:#1e293b;background:#fef9c3;border:1px solid #fde047;border-radius:5px;padding:5px 7px;margin-top:6px}",
      ".ps-footer{margin-top:18px;padding-top:8px;border-top:1px solid #e2e8f0;text-align:center;font-size:10.5px;font-weight:700;color:#64748b;letter-spacing:.02em;background:#fff}",
      "@media (max-width:680px){.ps-grid{column-count:1}}",
      "@media print{body{background:#fff;padding:0}.ps-toolbar{display:none!important}.ps-sheet{border:0;border-radius:0;padding:0 0 10mm;max-width:none}.ps-card{border-color:#94a3b8}.ps-mynote{-webkit-print-color-adjust:exact;print-color-adjust:exact}.ps-footer{position:fixed;left:0;right:0;bottom:0;margin:0;padding:5px 0 0;border-top:1px solid #cbd5e1;font-size:9.5px;color:#475569;background:#fff}}",
      "</style></head><body>",
      '<div class="ps-toolbar"><div style="font-weight:700;font-size:14px">Printable Sheet / Notes &bull; ' + totalQuestions + " question" + (totalQuestions === 1 ? "" : "s") + '</div><div><button class="ps-btn-print" onclick="window.print()">Print / Save as PDF</button><button class="ps-btn-close" onclick="window.close()">Close</button></div></div>',
      '<div class="ps-sheet">',
      '<div class="ps-header"><div><h1>' + escapeHtml(title) + '</h1><div style="font-size:12px;color:#475569;margin-top:2px">Examsure Printable Notes Sheet</div></div><div class="ps-meta">' + escapeHtml(user) + "<br>" + escapeHtml(dateStr) + " &bull; " + totalQuestions + " Qs</div></div>",
      sectionsHtml,
      '<div class="ps-footer">Examsure by Alekh Singh</div>',
      "</div></body></html>"
    ].join("");
  }

  function openCustomPrintSheet(printAll) {
    var store = readSheetStore();
    var cats = printAll
      ? store.categories.filter(function (c) { return c.items && c.items.length; })
      : store.categories.filter(function (c) { return c.id === activeSheetCatId; });

    if (!cats.length || !cats.some(function (c) { return c.items && c.items.length; })) {
      showToast("No questions in this sheet yet.");
      return;
    }

    var title = printAll ? "All Printable Sheets & Notes" : (cats[0].name + " — Notes Sheet");
    var html = buildCustomPrintSheetHtml(title, cats);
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
    a.download = "examsure-printable-notes.html";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
  }

  function openPrintSheet() {
    if (activeTab === "sheets") {
      openCustomPrintSheet(false);
      return;
    }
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

      var item = {
        id: matchedQ ? matchedQ.id : "",
        templateId: matchedTpl ? matchedTpl.id : "",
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

      var sheetBtn = document.createElement("button");
      sheetBtn.type = "button";
      sheetBtn.className = "rc-sheet-btn rc-review-sheet-btn";
      sheetBtn._rcItem = item;
      var inCats = getCategoriesForQuestion(item);
      if (inCats.length) {
        sheetBtn.classList.add("in-sheet");
        sheetBtn.textContent = "In Sheet (" + inCats.length + ")";
      } else {
        sheetBtn.textContent = "+ Printable Sheet";
      }
      sheetBtn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        openSheetPicker(item);
      });

      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "rc-copy rc-review-copy-btn";
      btn.textContent = "Copy to Explain";
      btn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        copyTextToClipboard(formatExplainPrompt(item), btn);
      });

      wrap.appendChild(sheetBtn);
      wrap.appendChild(btn);
      card.appendChild(wrap);
    });
  }

  function renderSheetsTab(list, printBtn, printAllBtn) {
    var store = readSheetStore();
    if (!activeSheetCatId || !store.categories.some(function (c) { return c.id === activeSheetCatId; })) {
      activeSheetCatId = store.lastCategoryId || store.categories[0].id;
    }
    var activeCat = store.categories.find(function (c) { return c.id === activeSheetCatId; }) || store.categories[0];
    var totalAll = getTotalSheetItems();

    if (printBtn) {
      printBtn.hidden = false;
      printBtn.textContent = "Print / Save PDF";
      printBtn.disabled = !(activeCat.items && activeCat.items.length);
    }
    if (printAllBtn) {
      printAllBtn.hidden = !(store.categories.length > 1 && totalAll > 0);
      printAllBtn.textContent = "Print All PDF";
    }

    var pillsHtml = store.categories.map(function (cat) {
      var count = Array.isArray(cat.items) ? cat.items.length : 0;
      return (
        '<button type="button" class="rc-cat-pill' + (cat.id === activeCat.id ? " active" : "") + '" data-cat-id="' + escapeHtml(cat.id) + '">' +
        escapeHtml(cat.name) + ' <span class="rc-cat-num">(' + count + ")</span></button>"
      );
    }).join("");

    var actionsHtml =
      '<div class="rc-cat-actions">' +
      '<div class="rc-cat-new">' +
      '<input type="text" class="rc-input" id="rcNewCatInput" placeholder="New category (e.g. Physics Formulas)">' +
      '<button type="button" class="rc-btn-primary" id="rcAddCatBtn">+ Add Category</button>' +
      "</div>" +
      '<div style="display:flex;gap:6px;flex-wrap:wrap">' +
      '<button type="button" class="rc-btn-secondary" id="rcRenameCatBtn">Rename</button>' +
      (store.categories.length > 1 ? '<button type="button" class="rc-remove" id="rcDeleteCatBtn">Delete Category</button>' : "") +
      "</div></div>";

    var itemsHtml = "";
    if (!activeCat.items || !activeCat.items.length) {
      itemsHtml = '<div class="rc-empty">No questions in <strong>' + escapeHtml(activeCat.name) + '</strong> yet.<br>Click <strong>+ Printable Sheet</strong> on any question in your exam review or Incorrect/Marked lists to add it here.</div>';
    } else {
      itemsHtml = activeCat.items.map(function (item, index) {
        var wrongHtml = item.selectedAnswer && item.selectedAnswer !== item.correctAnswer
          ? '<span class="rc-wrong">Your answer: ' + escapeHtml(item.selectedAnswer) + "</span><br>"
          : "";
        var explanationHtml = item.explanation
          ? '<div class="rc-answer">' + escapeHtml(item.explanation) + "</div>"
          : "";

        return (
          '<article class="rc-card rc-sheet-item-card" data-sheet-index="' + index + '">' +
          '<div class="rc-card-head">' +
          "<div><h3>" + escapeHtml(item.question) + '</h3><div class="rc-source">' + escapeHtml(item.sourceExam || "") + "</div></div>" +
          '<div class="rc-card-actions">' +
          '<button type="button" class="rc-copy rc-sheet-copy" data-sheet-index="' + index + '">Copy to Explain</button>' +
          '<button type="button" class="rc-remove rc-sheet-remove" data-sheet-index="' + index + '">Remove</button>' +
          "</div></div>" +
          '<div class="rc-answer">' + wrongHtml + (item.correctAnswer ? '<span class="rc-correct">Correct answer: ' + escapeHtml(item.correctAnswer) + "</span>" : "") + "</div>" +
          explanationHtml +
          '<div class="rc-note-box">' +
          '<div class="rc-note-label"><span>Personal Note (included on PDF)</span><span class="rc-note-saved" data-note-status="' + index + '" style="color:#15803d;font-weight:700"></span></div>' +
          '<textarea class="rc-note-input" data-sheet-note-index="' + index + '" placeholder="Add a formula, trick, or reminder for this question...">' + escapeHtml(item.note || "") + "</textarea>" +
          "</div>" +
          "</article>"
        );
      }).join("");
    }

    list.innerHTML = '<div class="rc-cat-bar">' + pillsHtml + "</div>" + actionsHtml + itemsHtml;
  }

  function renderPromptsTab(list, printBtn, printAllBtn) {
    if (printBtn) printBtn.hidden = true;
    if (printAllBtn) printAllBtn.hidden = true;

    var allPrompts = readPrompts();
    var editing = editingPromptId ? allPrompts.find(function (p) { return p.id === editingPromptId; }) : null;
    var query = promptSearch.trim().toLowerCase();
    var filtered = query
      ? allPrompts.filter(function (p) {
          return (p.title || "").toLowerCase().indexOf(query) >= 0 || (p.text || "").toLowerCase().indexOf(query) >= 0;
        })
      : allPrompts;

    var formHtml =
      '<div class="rc-form-box">' +
      "<h4>" + (editing ? "Edit Saved Prompt" : "Save New Prompt Locally") + "</h4>" +
      '<input type="text" class="rc-input" id="rcPromptTitle" placeholder="Prompt title (e.g. Tough Physics MCQs)" value="' + escapeHtml(editing ? editing.title : "") + '">' +
      '<textarea class="rc-textarea" id="rcPromptText" placeholder="Write or paste the prompt you want to reuse in future exams...">' + escapeHtml(editing ? editing.text : "") + "</textarea>" +
      '<div class="rc-form-row">' +
      '<span style="font-size:11.5px;color:#64748b">Stored locally in your browser (like saved exams)</span>' +
      '<div style="display:flex;gap:6px">' +
      (editing ? '<button type="button" class="rc-btn-secondary" id="rcPromptCancelEdit">Cancel</button>' : "") +
      '<button type="button" class="rc-btn-primary" id="rcPromptSaveBtn">' + (editing ? "Update Prompt" : "Save Prompt") + "</button>" +
      "</div></div></div>";

    var searchHtml = allPrompts.length
      ? '<div style="margin-bottom:10px"><input type="text" class="rc-input" id="rcPromptSearch" placeholder="Search saved prompts..." value="' + escapeHtml(promptSearch) + '"></div>'
      : "";

    var cardsHtml = "";
    if (!filtered.length) {
      cardsHtml = '<div class="rc-empty">' + (allPrompts.length ? "No saved prompts match your search." : "No saved prompts yet. Add one above or click <strong>Save Prompt</strong> below the exam generator prompt box.") + "</div>";
    } else {
      var hasGenerator = !!findGeneratorPromptTextarea();
      cardsHtml = filtered.map(function (p) {
        var dateLabel = p.updatedAt ? new Date(p.updatedAt).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "";
        return (
          '<article class="rc-prompt-card" data-prompt-id="' + escapeHtml(p.id) + '">' +
          '<div class="rc-prompt-card-head">' +
          "<div><h3>" + escapeHtml(p.title) + '</h3><div class="rc-prompt-meta">' + escapeHtml(dateLabel) + "</div></div>" +
          '<div class="rc-card-actions" style="flex-wrap:wrap;justify-content:flex-end">' +
          (hasGenerator ? '<button type="button" class="rc-btn-primary rc-prompt-use" data-prompt-id="' + escapeHtml(p.id) + '">Use</button>' : "") +
          '<button type="button" class="rc-copy rc-prompt-copy" data-prompt-id="' + escapeHtml(p.id) + '">Copy</button>' +
          '<button type="button" class="rc-btn-secondary rc-prompt-edit" data-prompt-id="' + escapeHtml(p.id) + '">Edit</button>' +
          '<button type="button" class="rc-remove rc-prompt-delete" data-prompt-id="' + escapeHtml(p.id) + '">Delete</button>' +
          "</div></div>" +
          '<div class="rc-prompt-body">' + escapeHtml(p.text) + "</div>" +
          "</article>"
        );
      }).join("");
    }

    list.innerHTML = formHtml + searchHtml + cardsHtml;
  }

  function renderList() {
    var list = document.getElementById("reviewCollectionsList");
    if (!list) return;

    document.querySelectorAll(".rc-tab").forEach(function (tab) {
      tab.classList.toggle("active", tab.dataset.tab === activeTab);
    });

    var printBtn = document.getElementById("rcPrintSheetBtn");
    var printAllBtn = document.getElementById("rcPrintAllSheetsBtn");
    var titleEl = document.getElementById("rcModalTitle");
    if (titleEl) {
      if (activeTab === "sheets") titleEl.textContent = "Your Printable Sheet / Notes";
      else if (activeTab === "prompts") titleEl.textContent = "Saved Prompts";
      else titleEl.textContent = "Overall Question Collections";
    }

    if (activeTab === "sheets") {
      renderSheetsTab(list, printBtn, printAllBtn);
      return;
    }
    if (activeTab === "prompts") {
      renderPromptsTab(list, printBtn, printAllBtn);
      return;
    }

    if (printAllBtn) printAllBtn.hidden = true;
    var key = activeTab === "incorrect" ? KEYS.incorrect : KEYS.marked;
    var items = readList(key);

    if (printBtn) {
      printBtn.hidden = false;
      printBtn.textContent = "Print / Save PDF";
      printBtn.disabled = !items.length;
    }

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
      var cats = getCategoriesForQuestion(item);
      var sheetLabel = cats.length ? "In Sheet (" + cats.length + ")" : "+ Sheet";

      return (
        '<article class="rc-card" data-index="' + index + '" role="button" tabindex="0">' +
        '<div class="rc-card-head">' +
        "<div><h3>" + escapeHtml(item.question) + '</h3><div class="rc-source">' + escapeHtml(item.sourceExam) + "</div></div>" +
        '<div class="rc-card-actions" style="flex-wrap:wrap;justify-content:flex-end">' +
        '<button type="button" class="rc-sheet-btn' + (cats.length ? " in-sheet" : "") + '" data-add-sheet-index="' + index + '">' + escapeHtml(sheetLabel) + "</button>" +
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

  function findNativeBackToDashboardButton() {
    return Array.from(document.querySelectorAll("button")).find(function (btn) {
      if (btn.id === "rcFloatingBackBtn") return false;
      return normalize(btn.textContent) === "Back to Dashboard";
    }) || null;
  }

  function syncFloatingBackButton() {
    var backBtn = document.getElementById("rcFloatingBackBtn");
    if (!backBtn) {
      backBtn = document.createElement("button");
      backBtn.type = "button";
      backBtn.id = "rcFloatingBackBtn";
      backBtn.hidden = true;
      backBtn.setAttribute("aria-label", "Back to Dashboard");
      backBtn.innerHTML = '<span aria-hidden="true">&#8592;</span><span>Back</span>';
      backBtn.addEventListener("click", function () {
        var nativeBtn = findNativeBackToDashboardButton();
        if (nativeBtn) {
          nativeBtn.click();
        } else {
          window.history.back();
        }
      });
      document.body.appendChild(backBtn);
    }

    var shouldShow = !isExamInProgress() && !!findNativeBackToDashboardButton();
    var shouldHide = !shouldShow;
    if (backBtn.hidden !== shouldHide) {
      backBtn.hidden = shouldHide;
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
    if (isEnsuringUI) return;
    isEnsuringUI = true;
    try {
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
      var dockActions = document.createElement("div");
      dockActions.className = "rc-dock-actions";
      dock.appendChild(dockActions);

      var promptsBtn = document.createElement("button");
      promptsBtn.type = "button";
      promptsBtn.id = "rcPromptsDockButton";
      promptsBtn.className = "rc-dock-btn";
      promptsBtn.textContent = "Saved Prompts";
      dockActions.appendChild(promptsBtn);

      var sheetDockBtn = document.createElement("button");
      sheetDockBtn.type = "button";
      sheetDockBtn.id = "rcSheetDockButton";
      sheetDockBtn.className = "rc-dock-btn";
      sheetDockBtn.innerHTML = 'Printable Sheet <span class="rc-dock-count" id="rcSheetDockCount" hidden>0</span>';
      dockActions.appendChild(sheetDockBtn);

      var button = document.createElement("button");
      button.type = "button";
      button.id = "reviewCollectionsButton";
      button.textContent = "Review Collections";
      dockActions.appendChild(button);

      var modal = document.createElement("div");
      modal.id = "reviewCollectionsModal";
      modal.innerHTML =
        '<div class="rc-panel" role="dialog" aria-modal="true" aria-label="Review question collections">' +
        '<div class="rc-header"><h2 id="rcModalTitle">Overall Question Collections</h2><button type="button" class="rc-close" aria-label="Close">&times;</button></div>' +
        '<div class="rc-tabs">' +
        '<div class="rc-tabs-group">' +
        '<button type="button" class="rc-tab active" data-tab="incorrect">Incorrect Questions</button>' +
        '<button type="button" class="rc-tab" data-tab="marked">Marked Questions</button>' +
        '<button type="button" class="rc-tab" data-tab="sheets">Printable Sheet / Notes</button>' +
        '<button type="button" class="rc-tab" data-tab="prompts">Saved Prompts</button>' +
        "</div>" +
        '<div class="rc-header-actions">' +
        '<button type="button" class="rc-print-btn" id="rcPrintAllSheetsBtn" hidden>Print All PDF</button>' +
        '<button type="button" class="rc-print-btn" id="rcPrintSheetBtn">Print / Save PDF</button>' +
        "</div>" +
        "</div>" +
        '<div class="rc-list" id="reviewCollectionsList"></div>' +
        "</div>";
      document.body.appendChild(modal);

      var pickerModal = document.createElement("div");
      pickerModal.id = "rcSheetPickerModal";
      pickerModal.innerHTML =
        '<div class="rc-picker-panel" role="dialog" aria-modal="true" aria-label="Add to printable sheet">' +
        '<div class="rc-picker-head"><h3>Add to Printable Sheet / Notes</h3><button type="button" class="rc-close" id="rcPickerClose" aria-label="Close">&times;</button></div>' +
        '<div class="rc-picker-q"></div>' +
        '<div id="rcPickerCats"></div>' +
        '<div class="rc-cat-new" style="margin:10px 0">' +
        '<input type="text" class="rc-input" id="rcPickerNewCat" placeholder="Create new category..." style="max-width:none;flex:1">' +
        '<button type="button" class="rc-btn-primary" id="rcPickerAddCat">+ Add</button>' +
        "</div>" +
        '<div class="rc-note-box">' +
        '<div class="rc-note-label"><span>Optional Note for this Question</span></div>' +
        '<textarea class="rc-note-input" id="rcPickerNote" placeholder="e.g. Remember sign change, formula, shortcut..."></textarea>' +
        "</div>" +
        '<div class="rc-form-row" style="margin-top:12px">' +
        '<button type="button" class="rc-btn-secondary" id="rcPickerOpenSheet">Open Printable Sheet</button>' +
        '<button type="button" class="rc-btn-primary" id="rcPickerDone">Done</button>' +
        "</div>" +
        "</div>";
      document.body.appendChild(pickerModal);

      pickerModal.addEventListener("input", function (ev) {
        if (ev.target.id === "rcPickerNote" && sheetPickerItem) {
          updateQuestionNoteEverywhere(sheetPickerItem, ev.target.value);
        }
      });

      pickerModal.addEventListener("click", function (ev) {
        var noteField = pickerModal.querySelector("#rcPickerNote");
        var currentNote = noteField ? noteField.value.trim() : "";

        if (ev.target === pickerModal || ev.target.closest("#rcPickerClose") || ev.target.closest("#rcPickerDone")) {
          if (sheetPickerItem) {
            var countSaved = updateQuestionNoteEverywhere(sheetPickerItem, currentNote);
            if (ev.target.closest("#rcPickerDone") && currentNote && countSaved === 0) {
              showToast("Select a category above to save this question & note.");
              return;
            }
          }
          pickerModal.classList.remove("open");
          refreshSheetButtonLabels();
          if (modal.classList.contains("open")) renderList();
          return;
        }
        if (ev.target.closest("#rcPickerOpenSheet")) {
          if (sheetPickerItem) updateQuestionNoteEverywhere(sheetPickerItem, currentNote);
          pickerModal.classList.remove("open");
          activeTab = "sheets";
          renderList();
          modal.classList.add("open");
          return;
        }
        if (ev.target.closest("#rcPickerAddCat")) {
          var newCatInput = pickerModal.querySelector("#rcPickerNewCat");
          var catName = (newCatInput.value || "").trim();
          if (!catName) return;
          var created = createSheetCategory(catName);
          if (created && sheetPickerItem) {
            addQuestionToCategory(created.id, sheetPickerItem, currentNote);
            activeSheetCatId = created.id;
            newCatInput.value = "";
            renderSheetPicker();
            refreshSheetButtonLabels();
            showToast("Added to " + created.name);
          }
          return;
        }
        var catRow = ev.target.closest(".rc-picker-cat[data-cat-id]");
        if (catRow && sheetPickerItem) {
          var cid = catRow.dataset.catId;
          if (catRow.classList.contains("checked")) {
            removeQuestionFromCategory(cid, sheetPickerItem);
            showToast("Removed from sheet");
          } else {
            addQuestionToCategory(cid, sheetPickerItem, currentNote);
            activeSheetCatId = cid;
            showToast("Added to printable sheet");
          }
          renderSheetPicker();
          refreshSheetButtonLabels();
        }
      });

      promptsBtn.addEventListener("click", function () {
        activeTab = "prompts";
        renderList();
        modal.classList.add("open");
      });

      sheetDockBtn.addEventListener("click", function () {
        activeTab = "sheets";
        renderList();
        modal.classList.add("open");
      });

      button.addEventListener("click", function () {
        activeTab = "incorrect";
        renderList();
        modal.classList.add("open");
      });

      modal.querySelector("#rcPrintSheetBtn").addEventListener("click", function () {
        openPrintSheet();
      });

      modal.querySelector("#rcPrintAllSheetsBtn").addEventListener("click", function () {
        openCustomPrintSheet(true);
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
      listEl.addEventListener("input", function (event) {
        if (event.target.id === "rcPromptSearch") {
          promptSearch = event.target.value || "";
          var pos = event.target.selectionStart;
          renderList();
          var nextSearch = document.getElementById("rcPromptSearch");
          if (nextSearch) {
            nextSearch.focus();
            try { nextSearch.setSelectionRange(pos, pos); } catch (e) {}
          }
          return;
        }
        if (event.target.classList.contains("rc-note-input") && event.target.dataset.sheetNoteIndex !== undefined) {
          var nIdx = Number(event.target.dataset.sheetNoteIndex);
          updateQuestionNoteInCategory(activeSheetCatId, nIdx, event.target.value);
          var statusEl = listEl.querySelector('[data-note-status="' + nIdx + '"]');
          if (statusEl) {
            statusEl.textContent = "Saved";
            window.setTimeout(function () { if (statusEl) statusEl.textContent = ""; }, 1200);
          }
        }
      });

      listEl.addEventListener("click", function (event) {
        if (activeTab === "sheets") {
          var catPill = event.target.closest(".rc-cat-pill[data-cat-id]");
          if (catPill) {
            activeSheetCatId = catPill.dataset.catId;
            renderList();
            return;
          }
          if (event.target.closest("#rcAddCatBtn")) {
            var input = listEl.querySelector("#rcNewCatInput");
            var name = input ? input.value.trim() : "";
            if (!name) {
              showToast("Enter a category name first.");
              return;
            }
            var createdCat = createSheetCategory(name);
            if (createdCat) {
              activeSheetCatId = createdCat.id;
              renderList();
              showToast("Category created: " + createdCat.name);
            }
            return;
          }
          if (event.target.closest("#rcRenameCatBtn")) {
            var st = readSheetStore();
            var cur = st.categories.find(function (c) { return c.id === activeSheetCatId; });
            if (!cur) return;
            var newName = window.prompt("Rename category:", cur.name);
            if (newName === null || !newName.trim()) return;
            renameSheetCategory(cur.id, newName);
            renderList();
            showToast("Renamed to " + newName.trim());
            return;
          }
          if (event.target.closest("#rcDeleteCatBtn")) {
            var stDel = readSheetStore();
            var curDel = stDel.categories.find(function (c) { return c.id === activeSheetCatId; });
            if (!curDel) return;
            if (!window.confirm('Delete category "' + curDel.name + '" and its saved sheet questions?')) return;
            if (deleteSheetCategory(curDel.id)) {
              activeSheetCatId = "";
              renderList();
              refreshSheetButtonLabels();
              showToast("Deleted category: " + curDel.name);
            }
            return;
          }
          var sCopy = event.target.closest(".rc-sheet-copy");
          if (sCopy) {
            var sStoreC = readSheetStore();
            var sCatC = sStoreC.categories.find(function (c) { return c.id === activeSheetCatId; });
            var sItemC = sCatC && sCatC.items[Number(sCopy.dataset.sheetIndex)];
            if (sItemC) copyTextToClipboard(formatExplainPrompt(sItemC), sCopy);
            return;
          }
          var sRem = event.target.closest(".rc-sheet-remove");
          if (sRem) {
            var sStoreR = readSheetStore();
            var sCatR = sStoreR.categories.find(function (c) { return c.id === activeSheetCatId; });
            var sItemR = sCatR && sCatR.items[Number(sRem.dataset.sheetIndex)];
            if (sItemR) {
              removeQuestionFromCategory(activeSheetCatId, sItemR);
              renderList();
              refreshSheetButtonLabels();
              showToast("Removed from sheet");
            }
            return;
          }
          return;
        }

        if (activeTab === "prompts") {
          if (event.target.closest("#rcPromptSaveBtn")) {
            var pTitle = (listEl.querySelector("#rcPromptTitle").value || "").trim();
            var pText = (listEl.querySelector("#rcPromptText").value || "").trim();
            if (!pText) {
              showToast("Please enter prompt text.");
              return;
            }
            var savedP = savePromptRecord(pTitle, pText, editingPromptId);
            editingPromptId = "";
            renderList();
            injectPromptToolbar();
            if (savedP) showToast("Saved prompt: " + savedP.title);
            return;
          }
          if (event.target.closest("#rcPromptCancelEdit")) {
            editingPromptId = "";
            renderList();
            return;
          }
          var useBtn = event.target.closest(".rc-prompt-use");
          if (useBtn) {
            var up = readPrompts().find(function (p) { return p.id === useBtn.dataset.promptId; });
            var ta = findGeneratorPromptTextarea();
            if (up && ta) {
              setReactTextareaValue(ta, up.text);
              modal.classList.remove("open");
              ta.focus();
              showToast("Loaded prompt: " + up.title);
            }
            return;
          }
          var pCopyBtn = event.target.closest(".rc-prompt-copy");
          if (pCopyBtn) {
            var cp = readPrompts().find(function (p) { return p.id === pCopyBtn.dataset.promptId; });
            if (cp) copyTextToClipboard(cp.text, pCopyBtn);
            return;
          }
          var pEditBtn = event.target.closest(".rc-prompt-edit");
          if (pEditBtn) {
            editingPromptId = pEditBtn.dataset.promptId || "";
            renderList();
            return;
          }
          var pDelBtn = event.target.closest(".rc-prompt-delete");
          if (pDelBtn) {
            var dp = readPrompts().find(function (p) { return p.id === pDelBtn.dataset.promptId; });
            if (dp && window.confirm('Delete saved prompt "' + dp.title + '"?')) {
              deletePromptRecord(dp.id);
              if (editingPromptId === dp.id) editingPromptId = "";
              renderList();
              injectPromptToolbar();
              showToast("Deleted prompt");
            }
            return;
          }
          return;
        }

        var key = activeTab === "incorrect" ? KEYS.incorrect : KEYS.marked;
        var addSheetBtn = event.target.closest("[data-add-sheet-index]");
        if (addSheetBtn) {
          event.stopPropagation();
          var targetQ = readList(key)[Number(addSheetBtn.dataset.addSheetIndex)];
          if (targetQ) openSheetPicker(targetQ);
          return;
        }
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
        if (activeTab === "sheets" || activeTab === "prompts") return;
        if (event.target.matches("input, textarea, select, button")) return;
        var card = event.target.closest(".rc-card");
        if (!card) return;
        event.preventDefault();
        var key = activeTab === "incorrect" ? KEYS.incorrect : KEYS.marked;
        openCollectionItem(readList(key)[Number(card.dataset.index)]);
      });
    }

    updateStreakBadge();
    updateSheetDockCount();
    injectReviewCopyButtons();
    injectPromptToolbar();
    syncFloatingBackButton();
    syncVisibility();
    } catch (err) {
      console.error("ensureUI error:", err);
    } finally {
      isEnsuringUI = false;
    }
  }

  document.addEventListener("keydown", function (event) {
    if (event.key !== "Escape") return;
    var picker = document.getElementById("rcSheetPickerModal");
    if (picker && picker.classList.contains("open")) {
      picker.classList.remove("open");
      return;
    }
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

  var observerTimer = null;
  var observer = new MutationObserver(function () {
    if (isEnsuringUI) return;
    if (observerTimer) return;
    observerTimer = window.setTimeout(function () {
      observerTimer = null;
      ensureUI();
      tryPendingReview();
    }, 30);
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
