(function () {
  "use strict";

  var KEYS = {
    incorrect: "examsure_overall_incorrect_questions",
    marked: "examsure_overall_marked_questions"
  };
  var selections = {};

  function read(key) {
    var value = localStorage.getItem(key);
    if (!value) return [];
    try {
      var items = JSON.parse(value);
      if (Array.isArray(items)) return items;
      console.error("Examsure review collection is not a list:", key);
    } catch (error) {
      console.error("Unable to read Examsure review collection:", key, error);
    }
    return [];
  }

  function write(key, items) {
    localStorage.setItem(key, JSON.stringify(items));
  }

  function getTemplates() {
    return read("pdf_test_prep_templates");
  }

  function getCurrentQuestion() {
    var heading = document.querySelector("h2");
    var examTitle = heading ? heading.textContent.trim() : "";
    var template = getTemplates().find(function (item) {
      return item.title === examTitle;
    });
    var paragraphs = Array.from(document.querySelectorAll("p"));
    var questionText = "";
    var templateQuestion = null;

    if (template) {
      template.questions.forEach(function (question) {
        if (templateQuestion) return;
        var paragraph = paragraphs.find(function (item) {
          return item.textContent.trim() === question.text && item.getClientRects().length > 0;
        });
        if (paragraph) {
          questionText = question.text;
          templateQuestion = question;
        }
      });
    }

    return {
      examTitle: examTitle,
      template: template,
      questionText: questionText,
      templateQuestion: templateQuestion
    };
  }

  function mergeQuestion(key, question) {
    var items = read(key);
    var existing = items.findIndex(function (item) {
      return item.sourceExam === question.sourceExam && item.question === question.question;
    });
    if (existing >= 0) items.splice(existing, 1);
    items.unshift(question);
    write(key, items);
  }

  function removeQuestion(key, question) {
    write(key, read(key).filter(function (item) {
      return !(item.sourceExam === question.sourceExam && item.question === question.question);
    }));
  }

  function buildQuestionRecord(current, selectedAnswer) {
    var source = current.templateQuestion;
    return {
      id: source ? source.id : "",
      templateId: current.template ? current.template.id : "",
      questionIndex: source ? current.template.questions.findIndex(function (question) {
        return question.id === source.id;
      }) : -1,
      sourceExam: current.examTitle,
      question: current.questionText,
      options: source ? source.options : [],
      correctAnswer: source ? source.correctAnswer : "",
      explanation: source ? source.explanation : "",
      selectedAnswer: selectedAnswer || "",
      addedAt: new Date().toISOString()
    };
  }

  function isExamInProgress() {
    return document.body.innerText.toLowerCase().indexOf("questions navigation") >= 0 &&
      Array.from(document.querySelectorAll("button")).some(function (button) {
        return button.innerText.toLowerCase().indexOf("finish & grade exam") >= 0;
      });
  }

  function scanIncorrectAtGrade() {
    getTemplates().forEach(function (template) {
      template.questions.forEach(function (question, questionIndex) {
        var selectedAnswer = selections[template.title + "::" + question.text];
        if (!selectedAnswer || selectedAnswer === question.correctAnswer) return;
        mergeQuestion(KEYS.incorrect, {
          id: question.id,
          templateId: template.id,
          questionIndex: questionIndex,
          sourceExam: template.title,
          question: question.text,
          options: question.options,
          correctAnswer: question.correctAnswer,
          explanation: question.explanation,
          selectedAnswer: selectedAnswer,
          addedAt: new Date().toISOString()
        });
      });
    });
    attachLatestAttemptToCollections();
  }

  function attachLatestAttemptToCollections() {
    var attempts = getAttemptsForCurrentUser();
    [KEYS.incorrect, KEYS.marked].forEach(function (key) {
      var items = read(key);
      var changed = false;
      items.forEach(function (item) {
        var matchingAttempts = attempts.filter(function (attempt) {
          return attempt.testId === item.templateId || attempt.testTitle === item.sourceExam;
        });
        var attempt = matchingAttempts.reverse().find(function (candidate) {
          return !candidate.answers || candidate.answers.some(function (answer) {
            return answer.questionId === item.id;
          });
        });
        if (attempt && item.attemptId !== attempt.id) {
          item.attemptId = attempt.id;
          changed = true;
        }
      });
      if (changed) write(key, items);
    });
  }

  function ensureStyles() {
    if (document.getElementById("review-collections-styles")) return;
    var style = document.createElement("style");
    style.id = "review-collections-styles";
    style.textContent =
      "#reviewCollectionsButton{position:fixed;right:20px;bottom:20px;z-index:10000;border:0;border-radius:999px;padding:12px 16px;background:#4f46e5;color:#fff;font-weight:800;box-shadow:0 10px 30px rgba(15,23,42,.25);cursor:pointer}" +
      "#reviewCollectionsButton[hidden]{display:none!important}" +
      "#reviewCollectionsModal{position:fixed;inset:0;z-index:10001;background:rgba(15,23,42,.45);display:none;align-items:center;justify-content:center;padding:20px}" +
      "#reviewCollectionsModal.open{display:flex}" +
      ".rc-panel{width:min(760px,100%);max-height:82vh;overflow:hidden;background:#fff;border-radius:18px;box-shadow:0 24px 70px rgba(15,23,42,.28)}" +
      ".rc-header{display:flex;align-items:center;justify-content:space-between;padding:18px 20px;border-bottom:1px solid #e2e8f0}" +
      ".rc-header h2{margin:0;color:#0f172a;font-size:20px}.rc-close{border:0;background:#e2e8f0;width:34px;height:34px;border-radius:50%;cursor:pointer;font-size:18px}" +
      ".rc-tabs{display:flex;gap:8px;padding:12px 20px;border-bottom:1px solid #e2e8f0}.rc-tab{border:0;border-radius:9px;padding:9px 12px;background:#f1f5f9;color:#475569;font-weight:800;cursor:pointer}" +
      ".rc-tab.active{background:#4f46e5;color:#fff}.rc-list{padding:16px 20px;overflow:auto;max-height:58vh}.rc-empty{text-align:center;color:#64748b;padding:32px 10px}" +
      ".rc-question-highlight{outline:3px solid #6366f1!important;outline-offset:8px;border-radius:12px;background:#eef2ff!important;box-shadow:0 0 0 8px rgba(99,102,241,.14)!important;scroll-margin-top:96px;transition:background .25s ease}" +
      ".rc-card{border:1px solid #e2e8f0;border-radius:12px;padding:14px;margin-bottom:12px;cursor:pointer;transition:border-color .15s,background .15s}.rc-card:hover{border-color:#a5b4fc;background:#fafaff}.rc-card-head{display:flex;justify-content:space-between;gap:12px}.rc-card h3{margin:0 0 8px;font-size:15px;color:#0f172a}.rc-source{color:#64748b;font-size:12px}.rc-remove{border:0;background:#fee2e2;color:#b91c1c;border-radius:8px;padding:6px 8px;cursor:pointer;font-weight:700}.rc-answer{margin-top:8px;font-size:13px;color:#334155}.rc-correct{color:#15803d;font-weight:800}.rc-wrong{color:#dc2626;font-weight:800}";
    document.head.appendChild(style);
  }

  function escapeHtml(value) {
    return String(value || "").replace(/[&<>"']/g, function (character) {
      return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[character];
    });
  }

  var activeTab = "incorrect";
  var pendingReview = null;
  var activeNavTimer = null;
  var activeRowTimer = null;

  function normalizeText(value) {
    return String(value || "").replace(/\s+/g, " ").trim();
  }

  function renderList() {
    var list = document.getElementById("reviewCollectionsList");
    var key = activeTab === "incorrect" ? KEYS.incorrect : KEYS.marked;
    var items = read(key);
    document.querySelectorAll(".rc-tab").forEach(function (tab) {
      tab.classList.toggle("active", tab.dataset.tab === activeTab);
    });
    if (!items.length) {
      list.innerHTML = '<div class="rc-empty">No ' + (activeTab === "incorrect" ? "incorrect" : "marked") + " questions saved yet.</div>";
      return;
    }
    list.innerHTML = items.map(function (item, index) {
      var answer = activeTab === "incorrect"
        ? '<div class="rc-answer"><span class="rc-wrong">Your answer: ' + escapeHtml(item.selectedAnswer) + '</span><br><span class="rc-correct">Correct answer: ' + escapeHtml(item.correctAnswer) + "</span></div>"
        : '<div class="rc-answer"><span class="rc-correct">Correct answer: ' + escapeHtml(item.correctAnswer) + "</span></div>";
      var explanation = item.explanation ? '<div class="rc-answer">' + escapeHtml(item.explanation) + "</div>" : "";
      return '<article class="rc-card" data-index="' + index + '" role="button" tabindex="0"><div class="rc-card-head"><div><h3>' + escapeHtml(item.question) + '</h3><div class="rc-source">' + escapeHtml(item.sourceExam) + '</div></div><button class="rc-remove" data-index="' + index + '">Delete</button></div>' + answer + explanation + "</article>";
    }).join("");
  }

  function clickElement(element) {
    if (element) element.click();
  }

  function findTemplate(item) {
    var templates = getTemplates();
    if (item.templateId) {
      var byId = templates.find(function (template) {
        return template.id === item.templateId;
      });
      if (byId) return byId;
    }
    return templates.find(function (template) {
      return template.title === item.sourceExam;
    }) || null;
  }

  function getAttempts() {
    var value = localStorage.getItem("pdf_test_prep_attempts");
    if (!value) return [];
    try {
      var attempts = JSON.parse(value);
      return Array.isArray(attempts) ? attempts : [];
    } catch (error) {
      console.error("Unable to read Examsure exam attempts:", error);
      return [];
    }
  }

  function getAttemptsForCurrentUser() {
    var username = localStorage.getItem("pdf_test_prep_current_user") || "Guest User";
    return getAttempts().filter(function (attempt) {
      return String(attempt.username || "").toLowerCase() === String(username).toLowerCase();
    });
  }

  function clearQuestionHighlights() {
    document.querySelectorAll(".rc-question-highlight").forEach(function (element) {
      element.classList.remove("rc-question-highlight");
    });
  }

  function highlightQuestion(questionText, questionIndex, questionList) {
    var normalizedQuestionText = normalizeText(questionText);
    var questionCards = Array.from(questionList.children);
    var card = null;
    if (Number.isInteger(questionIndex) && questionIndex >= 0 && questionCards[questionIndex]) {
      var indexedParagraph = questionCards[questionIndex].querySelector("p");
      if (indexedParagraph && normalizeText(indexedParagraph.textContent) === normalizedQuestionText) {
        card = questionCards[questionIndex];
      }
    }
    if (!card) {
      card = questionCards.find(function (questionCard) {
        var paragraph = questionCard.querySelector("p");
        return paragraph && normalizeText(paragraph.textContent) === normalizedQuestionText;
      });
    }
    if (!card && Number.isInteger(questionIndex) && questionIndex >= 0) {
      card = questionCards[questionIndex];
    }
    if (!card) return false;
    clearQuestionHighlights();
    card.classList.add("rc-question-highlight");
    window.requestAnimationFrame(function () {
      card.scrollIntoView({ behavior: "smooth", block: "center" });
    });
    return true;
  }

  function openExamLog(template, item, questionIndex) {
    if (activeNavTimer) {
      window.clearTimeout(activeNavTimer);
      activeNavTimer = null;
    }
    if (activeRowTimer) {
      window.clearInterval(activeRowTimer);
      activeRowTimer = null;
    }

    var allAttempts = getAttemptsForCurrentUser();
    var exactAttempts = allAttempts.filter(function (attempt) {
      return attempt.testId === template.id;
    });
    var matchingAttempts = exactAttempts.length ? exactAttempts : allAttempts.filter(function (attempt) {
      return attempt.testTitle === template.title || attempt.testTitle === item.sourceExam;
    });
    if (!matchingAttempts.length) {
      console.error("Examsure could not find an exam log for:", template.title);
      return;
    }
    var attempt = null;
    if (item.attemptId) {
      attempt = matchingAttempts.find(function (candidate) {
        return candidate.id === item.attemptId;
      }) || null;
    }
    if (!attempt) {
      attempt = matchingAttempts.slice().reverse().find(function (candidate) {
        return candidate.answers && candidate.answers.some(function (answer) {
          return answer.questionId === item.id;
        });
      }) || matchingAttempts[matchingAttempts.length - 1];
    }
    pendingReview = { attemptId: attempt.id, questionIndex: questionIndex, questionText: item.question, ready: false };

    var backButton = Array.from(document.querySelectorAll("button")).find(function (button) {
      return normalizeText(button.textContent) === "Back to Dashboard";
    });
    if (backButton) clickElement(backButton);

    activeNavTimer = window.setTimeout(function () {
      activeNavTimer = null;
      var analyticsTab = Array.from(document.querySelectorAll("button")).find(function (button) {
        return normalizeText(button.textContent).indexOf("Performance Analytics") === 0;
      });
      clickElement(analyticsTab);
    }, backButton ? 250 : 0);

    var reversedAttempts = allAttempts.slice().reverse();
    var exactRowIndex = reversedAttempts.findIndex(function (candidate) {
      return candidate.id === attempt.id;
    });
    var attemptTitle = normalizeText(attempt.testTitle || template.title || item.sourceExam);

    var openAttemptRow = function () {
      var rows = Array.from(document.querySelectorAll("tbody tr"));
      if (!rows.length) return false;

      if (exactRowIndex >= 0 && rows.length === reversedAttempts.length && rows[exactRowIndex]) {
        var exactRowText = normalizeText(rows[exactRowIndex].textContent);
        if (!attemptTitle || exactRowText.indexOf(attemptTitle) >= 0) {
          rows[exactRowIndex].click();
          if (pendingReview) pendingReview.ready = true;
          return true;
        }
      }

      var matchingRows = rows.filter(function (row) {
        var rowText = normalizeText(row.textContent);
        return rowText.indexOf(normalizeText(template.title)) >= 0 ||
          rowText.indexOf(normalizeText(item.sourceExam)) >= 0;
      });
      if (!matchingRows.length) return false;

      if (attempt.completedAt) {
        var attemptDate = new Date(attempt.completedAt).toLocaleDateString(undefined, {
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit"
        });
        var dateMatch = matchingRows.find(function (row) {
          return normalizeText(row.textContent).indexOf(normalizeText(attemptDate)) >= 0;
        });
        if (dateMatch) {
          dateMatch.click();
          if (pendingReview) pendingReview.ready = true;
          return true;
        }
      }

      var target = matchingRows[0];
      target.click();
      if (pendingReview) pendingReview.ready = true;
      return true;
    };
    var rowAttempts = 0;
    activeRowTimer = window.setInterval(function () {
      rowAttempts += 1;
      if (openAttemptRow()) {
        window.clearInterval(activeRowTimer);
        activeRowTimer = null;
      } else if (rowAttempts >= 40) {
        window.clearInterval(activeRowTimer);
        activeRowTimer = null;
      }
    }, 250);

  }

  function openCollectionItem(item) {
    if (!item) return;
    var template = findTemplate(item);
    var missingTemplate = !template;
    var questionIndex = Number.isInteger(item.questionIndex) ? item.questionIndex : -1;
    if (template) {
      var normalizedItemQuestion = normalizeText(item.question);
      var indexedQuestion = (questionIndex >= 0 && questionIndex < template.questions.length)
        ? template.questions[questionIndex]
        : null;
      var indexMatches = indexedQuestion &&
        ((item.id && indexedQuestion.id === item.id) ||
          normalizeText(indexedQuestion.text) === normalizedItemQuestion);
      if (!indexMatches) {
        var foundIndex = template.questions.findIndex(function (question) {
          return (item.id && question.id === item.id) ||
            normalizeText(question.text) === normalizedItemQuestion;
        });
        if (foundIndex >= 0) questionIndex = foundIndex;
      }
    }
    if (questionIndex < 0) questionIndex = 0;
    if (!template) {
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
      var templates = getTemplates();
      templates = templates.filter(function (savedTemplate) {
        return savedTemplate.id !== template.id;
      });
      templates.push(template);
      localStorage.setItem("pdf_test_prep_templates", JSON.stringify(templates));
      sessionStorage.setItem("examsure_pending_collection", JSON.stringify({
        templateId: template.id,
        item: item,
        questionIndex: questionIndex
      }));
    }
    pendingReview = { template: template, questionIndex: questionIndex, questionText: item.question };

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
    var reviewHeading = Array.from(document.querySelectorAll("h3")).find(function (heading) {
      return normalizeText(heading.textContent).toLowerCase() === "detailed question review & timings";
    });
    if (!reviewHeading) return;
    var questionList = reviewHeading.nextElementSibling;
    if (!questionList || !highlightQuestion(pendingReview.questionText, pendingReview.questionIndex, questionList)) return;
    pendingReview = null;
  }

  function syncVisibility() {
    var button = document.getElementById("reviewCollectionsButton");
    var modal = document.getElementById("reviewCollectionsModal");
    if (!button || !modal) return;
    button.hidden = isExamInProgress();
    if (button.hidden) modal.classList.remove("open");
  }

  function ensureModal() {
    ensureStyles();
    if (!document.getElementById("reviewCollectionsButton")) {
      var button = document.createElement("button");
      button.id = "reviewCollectionsButton";
      button.textContent = "Review Collections";
      document.body.appendChild(button);

      var modal = document.createElement("div");
      modal.id = "reviewCollectionsModal";
      modal.innerHTML =
        '<div class="rc-panel" role="dialog" aria-modal="true" aria-label="Review question collections">' +
        '<div class="rc-header"><h2>Overall Question Collections</h2><button class="rc-close" aria-label="Close">&times;</button></div>' +
        '<div class="rc-tabs"><button class="rc-tab active" data-tab="incorrect">Incorrect Questions</button><button class="rc-tab" data-tab="marked">Marked Questions</button></div>' +
        '<div class="rc-list" id="reviewCollectionsList"></div></div>';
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
      modal.querySelector(".rc-list").addEventListener("click", function (event) {
        var removeButton = event.target.closest(".rc-remove");
        if (removeButton) {
          var key = activeTab === "incorrect" ? KEYS.incorrect : KEYS.marked;
          var items = read(key);
          items.splice(Number(removeButton.dataset.index), 1);
          write(key, items);
          renderList();
          return;
        }
        var card = event.target.closest(".rc-card");
        if (!card) return;
        var collectionKey = activeTab === "incorrect" ? KEYS.incorrect : KEYS.marked;
        var collectionItems = read(collectionKey);
        openCollectionItem(collectionItems[Number(card.dataset.index)]);
      });
      modal.querySelector(".rc-list").addEventListener("keydown", function (event) {
        if (event.key !== "Enter" && event.key !== " ") return;
        var card = event.target.closest(".rc-card");
        if (!card) return;
        event.preventDefault();
        var collectionKey = activeTab === "incorrect" ? KEYS.incorrect : KEYS.marked;
        var collectionItems = read(collectionKey);
        openCollectionItem(collectionItems[Number(card.dataset.index)]);
      });
    }
    syncVisibility();
  }

  document.addEventListener("click", function (event) {
    var element = event.target.closest("button");
    if (!element || !isExamInProgress()) return;
    var text = element.innerText.trim();

    if (/^[A-D]/.test(text)) {
      var current = getCurrentQuestion();
      if (!current.templateQuestion || !current.questionText) return;
      var label = text.charAt(0).toUpperCase();
      var answerIndex = label.charCodeAt(0) - 65;
      var answer = current.templateQuestion.options[answerIndex];
      if (answer === undefined) answer = text.slice(1).trim();
      selections[current.examTitle + "::" + current.questionText] = answer;
    } else if (/^Clear answer$/i.test(text)) {
      var answeredQuestion = getCurrentQuestion();
      delete selections[answeredQuestion.examTitle + "::" + answeredQuestion.questionText];
    } else if (/Flag(?:ged)? for Review|Remove Flag/i.test(text)) {
      var flaggedQuestion = getCurrentQuestion();
      if (!flaggedQuestion.templateQuestion || !flaggedQuestion.questionText) return;
      var record = buildQuestionRecord(
        flaggedQuestion,
        selections[flaggedQuestion.examTitle + "::" + flaggedQuestion.questionText] || ""
      );
      if (/Flagged for Review|Remove Flag/i.test(text)) {
        removeQuestion(KEYS.marked, record);
      } else {
        mergeQuestion(KEYS.marked, record);
      }
    } else if (/Yes, Submit Exam/i.test(text)) {
      window.setTimeout(scanIncorrectAtGrade, 150);
    }
  }, true);

  var observer = new MutationObserver(function () {
    ensureModal();
    tryPendingReview();
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
  window.setInterval(tryPendingReview, 250);

  var pendingCollection = sessionStorage.getItem("examsure_pending_collection");
  if (pendingCollection) {
    sessionStorage.removeItem("examsure_pending_collection");
    try {
      var restored = JSON.parse(pendingCollection);
      var restoredTemplate = getTemplates().find(function (template) {
        return template.id === restored.templateId;
      });
      if (restoredTemplate) {
        window.setTimeout(function () {
          openExamLog(restoredTemplate, restored.item, restored.questionIndex);
        }, 350);
      }
    } catch (error) {
      console.error("Unable to restore Examsure collection navigation:", error);
    }
  }
  ensureModal();
})();
