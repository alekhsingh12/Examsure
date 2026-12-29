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
      "#reviewCollectionsButton{position:fixed;right:20px;bottom:20px;z-index:10000;border:0;border-radius:999px;padding:12px 16px;background:#4f46e5;color:#fff;font-weight:800;box-shadow:0 10px 30px rgba(15,23,42,.25);cursor:pointer}",
      "#reviewCollectionsButton[hidden]{display:none!important}",
      "#reviewCollectionsModal{position:fixed;inset:0;z-index:10001;background:rgba(15,23,42,.45);display:none;align-items:center;justify-content:center;padding:20px}",
      "#reviewCollectionsModal.open{display:flex}",
      ".rc-panel{width:min(760px,100%);max-height:82vh;overflow:hidden;background:#fff;border-radius:18px;box-shadow:0 24px 70px rgba(15,23,42,.28)}",
      ".rc-header{display:flex;align-items:center;justify-content:space-between;padding:18px 20px;border-bottom:1px solid #e2e8f0}",
      ".rc-header h2{margin:0;color:#0f172a;font-size:20px}",
      ".rc-close{border:0;background:#e2e8f0;width:34px;height:34px;border-radius:50%;cursor:pointer;font-size:18px}",
      ".rc-tabs{display:flex;gap:8px;padding:12px 20px;border-bottom:1px solid #e2e8f0}",
      ".rc-tab{border:0;border-radius:9px;padding:9px 12px;background:#f1f5f9;color:#475569;font-weight:800;cursor:pointer}",
      ".rc-tab.active{background:#4f46e5;color:#fff}",
      ".rc-list{padding:16px 20px;overflow:auto;max-height:58vh}",
      ".rc-empty{text-align:center;color:#64748b;padding:32px 10px}",
      ".rc-question-highlight{outline:3px solid #6366f1!important;outline-offset:8px;border-radius:12px;background:#eef2ff!important;box-shadow:0 0 0 8px rgba(99,102,241,.14)!important;scroll-margin-top:96px;transition:background .25s ease}",
      ".rc-card{border:1px solid #e2e8f0;border-radius:12px;padding:14px;margin-bottom:12px;cursor:pointer;transition:border-color .15s,background .15s}",
      ".rc-card:hover{border-color:#a5b4fc;background:#fafaff}",
      ".rc-card-head{display:flex;justify-content:space-between;gap:12px}",
      ".rc-card h3{margin:0 0 8px;font-size:15px;color:#0f172a}",
      ".rc-source{color:#64748b;font-size:12px}",
      ".rc-remove{border:0;background:#fee2e2;color:#b91c1c;border-radius:8px;padding:6px 8px;cursor:pointer;font-weight:700;height:fit-content}",
      ".rc-answer{margin-top:8px;font-size:13px;color:#334155}",
      ".rc-correct{color:#15803d;font-weight:800}",
      ".rc-wrong{color:#dc2626;font-weight:800}"
    ].join("");
    document.head.appendChild(style);
  }

  function renderList() {
    var list = document.getElementById("reviewCollectionsList");
    if (!list) return;

    var key = activeTab === "incorrect" ? KEYS.incorrect : KEYS.marked;
    var items = readList(key);

    document.querySelectorAll(".rc-tab").forEach(function (tab) {
      tab.classList.toggle("active", tab.dataset.tab === activeTab);
    });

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
        '<button type="button" class="rc-remove" data-index="' + index + '">Delete</button>' +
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
    var button = document.getElementById("reviewCollectionsButton");
    var modal = document.getElementById("reviewCollectionsModal");
    if (!button || !modal) return;

    var hidden = isExamInProgress();
    if (hidden === lastVisibilityState) return;
    lastVisibilityState = hidden;
    button.hidden = hidden;
    if (hidden) modal.classList.remove("open");
  }

  function ensureUI() {
    injectStyles();

    if (!document.getElementById("reviewCollectionsButton")) {
      var button = document.createElement("button");
      button.type = "button";
      button.id = "reviewCollectionsButton";
      button.textContent = "Review Collections";
      document.body.appendChild(button);

      var modal = document.createElement("div");
      modal.id = "reviewCollectionsModal";
      modal.innerHTML =
        '<div class="rc-panel" role="dialog" aria-modal="true" aria-label="Review question collections">' +
        '<div class="rc-header"><h2>Overall Question Collections</h2><button type="button" class="rc-close" aria-label="Close">&times;</button></div>' +
        '<div class="rc-tabs">' +
        '<button type="button" class="rc-tab active" data-tab="incorrect">Incorrect Questions</button>' +
        '<button type="button" class="rc-tab" data-tab="marked">Marked Questions</button>' +
        "</div>" +
        '<div class="rc-list" id="reviewCollectionsList"></div>' +
        "</div>";
      document.body.appendChild(modal);

      button.addEventListener("click", function () {
        renderList();
        modal.classList.add("open");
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
        var removeBtn = event.target.closest(".rc-remove");
        var key = activeTab === "incorrect" ? KEYS.incorrect : KEYS.marked;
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

    syncVisibility();
  }

  document.addEventListener("keydown", function (event) {
    if (event.key !== "Escape") return;
    var modal = document.getElementById("reviewCollectionsModal");
    if (modal && modal.classList.contains("open")) {
      modal.classList.remove("open");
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
