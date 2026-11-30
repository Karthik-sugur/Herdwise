(function () {
  "use strict";

  const RECORDS_KEY = "milkcheck.records.v1";
  const ANIMALS_KEY = "milkcheck.animals.v1";
  const animalDefaults = [
    { id: "lakshmi", name: "Lakshmi", aliases: ["लक्ष्मी", "ಲಕ್ಷ್ಮಿ"], breed: "Gir · 4 years", color: "tone-0" },
    { id: "gauri", name: "Gauri", aliases: ["गौरी", "ಗೌರಿ"], breed: "Hallikar · 3 years", color: "tone-1" },
    { id: "chinni", name: "Chinni", aliases: ["चिन्नी", "ಚಿನ್ನಿ"], breed: "Crossbreed · 2 years", color: "tone-2" }
  ];
  const recognitionLanguages = {
    "en-IN": "English (India)",
    "hi-IN": "हिन्दी",
    "kn-IN": "ಕನ್ನಡ"
  };
  const numberWords = {
    zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6,
    seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
    thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
    eighteen: 18, nineteen: 19, twenty: 20, "half": 0.5
  };
  const localizedNumberWords = {
    "एक": 1, "दो": 2, "तीन": 3, "चार": 4, "पांच": 5, "पाँच": 5,
    "छह": 6, "सात": 7, "आठ": 8, "नौ": 9, "दस": 10, "ग्यारह": 11,
    "बारह": 12, "पंद्रह": 15, "बीस": 20,
    "ಒಂದು": 1, "ಎರಡು": 2, "ಮೂರು": 3, "ನಾಲ್ಕು": 4, "ಐದು": 5,
    "ಆರು": 6, "ಏಳು": 7, "ಎಂಟು": 8, "ಒಂಬತ್ತು": 9, "ಹತ್ತು": 10,
    "ಹನ್ನೊಂದು": 11, "ಹನ್ನೆರಡು": 12, "ಹದಿನೈದು": 15, "ಇಪ್ಪತ್ತು": 20
  };
  const intents = {
    milk: /milk|litre|liter|yield|gave|milked|दूध|लीटर|लिटर|दिया|दूध निकाला|ಹಾಲು|ಲೀಟರ್|ಕೊಟ್ಟ|ಹಾಲು ಕರೆಯ/,
    expense: /₹|rupee|spent|paid|bought|purchase|expense|feed|fodder|खर्च|रुपये|रुपया|चारा|खरीद|भुगतान|ಖರ್ಚು|ರೂಪಾಯಿ|ಮೇವು|ಖರೀದಿ|ವೆಚ್ಚ/,
    health: /health|sick|vet|treatment|medicine|fever|vaccin|pregnan|check.?up|pain|injur|बीमार|बुखार|पशु.?चिकित्सक|डॉक्टर|दवा|इलाज|टीका|चोट|दर्द|ಅನಾರೋಗ್ಯ|ಜ್ವರ|ಪಶುವೈದ್ಯ|ವೈದ್ಯ|ಔಷಧಿ|ಚಿಕಿತ್ಸೆ|ಲಸಿಕೆ|ನೋವು|ಗಾಯ/
  };
  const recognitionApi = window.SpeechRecognition || window.webkitSpeechRecognition;
  let recognition = null;
  let mediaRecorder = null;
  let recordingStream = null;
  let audioChunks = [];
  let listening = false;
  let cartesiaConfigured = false;
  let toastTimer = null;
  let showAllActivity = false;
  let serverConnected = false;
  let serverSyncComplete = false;
  let flushingChanges = false;
  let pendingRecords = [];
  let pendingAnimals = [];

  const elements = {
    activityList: document.getElementById("activity-list"),
    activityEmpty: document.getElementById("activity-empty"),
    transcript: document.getElementById("transcript-input"),
    speakButton: document.getElementById("speak-button"),
    speakLabel: document.getElementById("speak-label"),
    voiceStatus: document.getElementById("voice-status"),
    language: document.getElementById("language-select"),
    toast: document.getElementById("toast")
  };

  function localDate(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return year + "-" + month + "-" + day;
  }

  function dateOffset(days) {
    const date = new Date();
    date.setDate(date.getDate() + days);
    return localDate(date);
  }

  function createId() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  function seedRecords() {
    return [
      { id: "seed-1", type: "milk", date: dateOffset(0), time: "07:10", animalId: "lakshmi", amount: 5, unit: "L", description: "Morning milk yield", source: "voice" },
      { id: "seed-2", type: "milk", date: dateOffset(0), time: "06:45", animalId: "gauri", amount: 4.2, unit: "L", description: "Morning milk yield", source: "voice" },
      { id: "seed-3", type: "expense", date: dateOffset(0), time: "08:20", category: "Feed", amount: 1800, description: "Feed purchase", source: "voice" },
      { id: "seed-4", type: "health", date: dateOffset(-1), time: "16:30", animalId: "chinni", description: "Vet follow-up for vaccination", followUp: true, source: "note" },
      { id: "seed-5", type: "milk", date: dateOffset(-1), time: "07:00", animalId: "lakshmi", amount: 4.6, unit: "L", description: "Morning milk yield", source: "voice" },
      { id: "seed-6", type: "milk", date: dateOffset(-1), time: "06:50", animalId: "gauri", amount: 4.1, unit: "L", description: "Morning milk yield", source: "voice" }
    ];
  }

  function loadJson(key, fallback) {
    try {
      const value = window.localStorage.getItem(key);
      return value ? JSON.parse(value) : fallback;
    } catch (error) {
      console.error("Could not read MilkCheck data.", error);
      return fallback;
    }
  }

  function saveJson(key, value) {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
    } catch (error) {
      console.error("Could not save MilkCheck data.", error);
      showToast("Couldn't save on this device. Check your browser storage.");
    }
  }

  async function apiRequest(path, options) {
    const requestOptions = Object.assign({ headers: { "Content-Type": "application/json" } }, options || {});
    const response = await window.fetch(path, requestOptions);
    let result;
    try {
      result = await response.json();
    } catch (error) {
      throw new Error("The farm server returned an unreadable response.");
    }
    if (!response.ok) {
      const requestError = new Error(result.error || "Farm server request failed.");
      requestError.status = response.status;
      throw requestError;
    }
    return result;
  }

  function setSyncStatus(message, connected) {
    document.getElementById("sync-label").textContent = message;
    document.getElementById("storage-note").textContent = connected ? "Saved in your farm database" : "Your records stay on this device";
    document.querySelector(".sync-indicator").style.background = connected ? "#76a783" : "#e2a35e";
  }

  async function flushPendingChanges() {
    if (!serverConnected || flushingChanges) return;
    flushingChanges = true;
    try {
      while (pendingAnimals.length) {
        await apiRequest("/api/animals", { method: "POST", body: JSON.stringify(pendingAnimals[0]) });
        pendingAnimals.shift();
      }
      while (pendingRecords.length) {
        await apiRequest("/api/records", { method: "POST", body: JSON.stringify(pendingRecords[0]) });
        pendingRecords.shift();
      }
      setSyncStatus("Synced to farm database", true);
    } catch (error) {
      console.error("Farm server sync failed.", error);
      serverConnected = false;
      setSyncStatus("Saved here · sync needs attention", false);
      showToast("Saved on this device, but server sync failed: " + error.message);
    } finally {
      flushingChanges = false;
    }
  }

  function queueRecordForSync(record) {
    if (serverConnected || !serverSyncComplete) {
      pendingRecords.push(record);
      flushPendingChanges();
    }
  }

  function queueAnimalForSync(animal) {
    if (serverConnected || !serverSyncComplete) {
      pendingAnimals.push(animal);
      flushPendingChanges();
    }
  }

  async function syncWithServer() {
    const localRecords = records.slice();
    const localAnimals = animals.slice();
    try {
      let remote = await apiRequest("/api/state");
      let bootstrapped = false;
      if (!remote.records.length) {
        try {
          const bootstrapRecordIds = new Set(records.concat(pendingRecords).map(function (record) { return record.id; }));
          const bootstrapAnimalIds = new Set(animals.concat(pendingAnimals).map(function (animal) { return animal.id; }));
          await apiRequest("/api/bootstrap", {
            method: "POST",
            body: JSON.stringify({
              animals: animals.concat(pendingAnimals.filter(function (animal) { return !animals.some(function (item) { return item.id === animal.id; }); })),
              records: records.concat(pendingRecords.filter(function (record) { return !records.some(function (item) { return item.id === record.id; }); }))
            })
          });
          bootstrapped = true;
          pendingRecords = pendingRecords.filter(function (record) { return !bootstrapRecordIds.has(record.id); });
          pendingAnimals = pendingAnimals.filter(function (animal) { return !bootstrapAnimalIds.has(animal.id); });
        } catch (error) {
          if (error.status !== 409) throw error;
          remote = await apiRequest("/api/state");
        }
      }

      if (bootstrapped) {
        pendingRecords = [];
        pendingAnimals = [];
      } else {
        const remoteRecordIds = new Set(remote.records.map(function (record) { return record.id; }));
        const remoteAnimalIds = new Set(remote.animals.map(function (animal) { return animal.id; }));
        const unsyncedRecords = localRecords.concat(pendingRecords).filter(function (record, index, list) {
          return !remoteRecordIds.has(record.id) && list.findIndex(function (item) { return item.id === record.id; }) === index;
        });
        const unsyncedAnimals = localAnimals.concat(pendingAnimals).filter(function (animal, index, list) {
          return !remoteAnimalIds.has(animal.id) && list.findIndex(function (item) { return item.id === animal.id; }) === index;
        });
        records = remote.records.concat(unsyncedRecords);
        animals = remote.animals.concat(unsyncedAnimals);
        pendingRecords = pendingRecords.concat(unsyncedRecords);
        pendingAnimals = pendingAnimals.concat(unsyncedAnimals);
        saveJson(RECORDS_KEY, records);
        saveJson(ANIMALS_KEY, animals);
      }
      serverConnected = true;
      serverSyncComplete = true;
      render();
      await flushPendingChanges();
    } catch (error) {
      console.warn("MilkCheck server is unavailable; using this device's saved data.", error);
      serverConnected = false;
      serverSyncComplete = true;
      setSyncStatus("Saved on this device", false);
    }
  }

  let animals = loadJson(ANIMALS_KEY, animalDefaults);
  if (!Array.isArray(animals)) animals = animalDefaults;
  animals = animals.map(function (animal) {
    const defaultAnimal = animalDefaults.find(function (item) { return item.id === animal.id; });
    return Object.assign({}, defaultAnimal || {}, animal, {
      aliases: animal.aliases || (defaultAnimal && defaultAnimal.aliases) || []
    });
  });
  let records = loadJson(RECORDS_KEY, null);
  if (!Array.isArray(records)) {
    records = seedRecords();
    saveJson(RECORDS_KEY, records);
  }
  if (!window.localStorage.getItem(ANIMALS_KEY)) saveJson(ANIMALS_KEY, animals);

  function animalName(id) {
    const animal = animals.find(function (item) { return item.id === id; });
    return animal ? animal.name : "Farm";
  }

  function formatCurrency(amount) {
    return new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 }).format(amount || 0);
  }

  function formatDateLabel(dateString) {
    if (dateString === dateOffset(0)) return "Today";
    if (dateString === dateOffset(-1)) return "Yesterday";
    return new Date(dateString + "T12:00:00").toLocaleDateString("en-IN", { day: "numeric", month: "short" });
  }

  function formatTime(timeString) {
    if (!timeString) return "";
    const parts = timeString.split(":");
    const date = new Date();
    date.setHours(Number(parts[0]), Number(parts[1]), 0, 0);
    return date.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
  }

  function setDateLabels() {
    const now = new Date();
    document.getElementById("today-label").textContent = now.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
    document.getElementById("date-button-label").textContent = now.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
    const hour = now.getHours();
    document.querySelector("h1").firstChild.textContent = (hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening") + ", Veeresh ";
  }

  function recordsFor(type, date) {
    return records.filter(function (record) {
      return record.type === type && (!date || record.date === date);
    });
  }

  function totalFor(type, date) {
    return recordsFor(type, date).reduce(function (sum, record) {
      return sum + (Number(record.amount) || 0);
    }, 0);
  }

  function renderStats() {
    const todayMilk = totalFor("milk", dateOffset(0));
    const yesterdayMilk = totalFor("milk", dateOffset(-1));
    const todayExpenses = totalFor("expense", dateOffset(0));
    const healthEvents = recordsFor("health").filter(function (record) { return record.followUp; });
    const difference = yesterdayMilk ? Math.round((todayMilk - yesterdayMilk) / yesterdayMilk * 100) : 0;

    document.getElementById("milk-total").textContent = todayMilk.toFixed(todayMilk % 1 ? 1 : 0);
    document.getElementById("milk-trend").textContent = difference > 0 ? "↑ " + difference + "%" : difference < 0 ? "↓ " + Math.abs(difference) + "%" : "—";
    document.getElementById("milk-note").textContent = recordsFor("milk", dateOffset(0)).length + " milkings";
    document.getElementById("expense-total").textContent = formatCurrency(todayExpenses);
    document.getElementById("expense-note").textContent = recordsFor("expense", dateOffset(0)).length + " purchase" + (recordsFor("expense", dateOffset(0)).length === 1 ? "" : "s");
    document.getElementById("expense-progress").style.width = Math.min(100, todayExpenses / 3000 * 100) + "%";
    document.getElementById("herd-total").textContent = animals.length;
    document.getElementById("animal-count").textContent = animals.length;
    document.getElementById("health-note").textContent = healthEvents.length ? healthEvents.length + " follow-up" + (healthEvents.length === 1 ? "" : "s") + " to check" : "All looking good";
    document.querySelector(".health-dot").style.background = healthEvents.length ? "#e4a15b" : "#72a17a";
    document.getElementById("follow-up-dot").classList.toggle("hidden", healthEvents.length === 0);
    document.getElementById("animal-avatars").innerHTML = animals.slice(0, 4).map(function (animal, index) {
      return '<span class="tone-' + (index % 3) + '">' + escapeHtml(animal.name.charAt(0)) + "</span>";
    }).join("");
  }

  function renderActivity() {
    const sorted = records.slice().sort(function (a, b) {
      return (b.date + "T" + (b.time || "00:00")).localeCompare(a.date + "T" + (a.time || "00:00"));
    });
    const visible = showAllActivity ? sorted : sorted.slice(0, 5);
    elements.activityList.innerHTML = visible.map(function (record) {
      const typeLabel = record.type === "milk" ? "milk" : record.type === "expense" ? "expense" : record.type === "health" ? "health" : "note";
      const icon = record.type === "milk" ? "◒" : record.type === "expense" ? "₹" : record.type === "health" ? "✚" : "✧";
      let title = record.description;
      if (record.type === "milk") title = animalName(record.animalId) + " gave " + Number(record.amount).toLocaleString("en-IN") + " litres";
      if (record.type === "expense") title = (record.category || "Farm") + " expense · ₹" + formatCurrency(record.amount);
      if (record.type === "health") title = animalName(record.animalId) + " · " + record.description;
      const detail = formatDateLabel(record.date) + (record.time ? " · " + formatTime(record.time) : "") + (record.source === "voice" ? " · Voice note" : "");
      const amount = record.type === "milk" ? "+" + Number(record.amount).toLocaleString("en-IN") + " L" : "";
      return '<article class="activity-item"><span class="activity-symbol ' + typeLabel + '" aria-hidden="true">' + icon + '</span><div class="activity-copy"><strong>' + escapeHtml(title) + '</strong><p>' + escapeHtml(detail) + '</p></div><span class="activity-amount">' + amount + '</span><span class="activity-time">' + escapeHtml(record.time ? formatTime(record.time) : "") + "</span></article>";
    }).join("");
    elements.activityEmpty.classList.toggle("hidden", records.length > 0);
    document.getElementById("view-all").textContent = showAllActivity ? "Show less ↑" : "View all →";
  }

  function renderFollowups() {
    const followups = records.filter(function (record) { return record.type === "health" && record.followUp; })
      .sort(function (a, b) { return (b.date + b.time).localeCompare(a.date + a.time); });
    document.getElementById("followup-count").textContent = followups.length;
    document.getElementById("followup-list").innerHTML = followups.length ? followups.slice(0, 3).map(function (record) {
      return '<article class="followup-item"><span class="followup-icon" aria-hidden="true">⌁</span><div class="followup-copy"><strong>' + escapeHtml(animalName(record.animalId)) + " · " + escapeHtml(record.description) + '</strong><p>Recorded ' + escapeHtml(formatDateLabel(record.date).toLowerCase()) + ". Check in when you can.</p></div></article>";
    }).join("") : '<div class="followup-empty"><span aria-hidden="true">✓</span>Nothing pending — you’re all caught up.</div>';
  }

  function renderHerd() {
    document.getElementById("herd-list").innerHTML = animals.length ? animals.map(function (animal, index) {
      const yieldToday = recordsFor("milk", dateOffset(0)).filter(function (record) { return record.animalId === animal.id; }).reduce(function (sum, record) { return sum + Number(record.amount || 0); }, 0);
      return '<article class="herd-item"><span class="cow-avatar tone-' + (index % 3) + '" aria-hidden="true">♧</span><div class="herd-copy"><strong>' + escapeHtml(animal.name) + '</strong><small>' + escapeHtml(animal.breed || "Farm animal") + '</small></div><span class="herd-yield">' + (yieldToday ? yieldToday.toLocaleString("en-IN") + " L today" : "No yield yet") + "</span></article>";
    }).join("") : '<div class="followup-empty">Add an animal when you are ready.</div>';
  }

  function render() {
    renderStats();
    renderActivity();
    renderFollowups();
    renderHerd();
  }

  function escapeHtml(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (char) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char];
    });
  }

  function showToast(message) {
    elements.toast.textContent = message;
    elements.toast.classList.add("visible");
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () { elements.toast.classList.remove("visible"); }, 3500);
  }

  function normalizeNumber(value) {
    if (value == null) return null;
    const cleaned = normalizeDigits(String(value)).replace(/,/g, "").trim().toLowerCase();
    if (Object.prototype.hasOwnProperty.call(numberWords, cleaned)) return numberWords[cleaned];
    if (Object.prototype.hasOwnProperty.call(localizedNumberWords, cleaned)) return localizedNumberWords[cleaned];
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? parsed : null;
  }

  function normalizeDigits(value) {
    return value.replace(/[०-९]/g, function (digit) {
      return String("०१२३४५६७८९".indexOf(digit));
    }).replace(/[೦-೯]/g, function (digit) {
      return String("೦೧೨೩೪೫೬೭೮೯".indexOf(digit));
    });
  }

  function findAmount(text) {
    const normalized = normalizeDigits(text);
    const numericMatch = normalized.match(/(?:₹\s*)?(\d[\d,]*(?:\.\d+)?)/);
    if (numericMatch) return normalizeNumber(numericMatch[1]);
    const englishMatch = normalized.match(/\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|half)\b/i);
    if (englishMatch) return normalizeNumber(englishMatch[1]);
    const word = Object.keys(localizedNumberWords).find(function (token) {
      return normalized.includes(token);
    });
    return word ? normalizeNumber(word) : null;
  }

  function findAnimal(text) {
    const normalized = text.toLocaleLowerCase();
    return animals.find(function (animal) {
      const names = [animal.name].concat(animal.aliases || []);
      return names.some(function (name) { return normalized.includes(name.toLocaleLowerCase()); });
    }) || null;
  }

  function isQuestion(text) {
    return /^(how|what|when|which|show|tell|did|do|is|are|can)\b/i.test(text.trim()) ||
      /कितना|कितनी|क्या|कब|दिखाओ|बताओ|ಎಷ್ಟು|ಏನು|ಯಾವಾಗ|ತೋರಿಸು|ಹೇಳು/.test(text) ||
      /\?$/.test(text.trim());
  }

  function answerQuestion(text) {
    const normalized = text.toLocaleLowerCase();
    const animal = findAnimal(text);
    if (intents.milk.test(normalized)) {
      const matching = records.filter(function (record) {
        return record.type === "milk" && record.date === dateOffset(0) && (!animal || record.animalId === animal.id);
      });
      const total = matching.reduce(function (sum, record) { return sum + Number(record.amount || 0); }, 0);
      const subject = animal ? animal.name : "your herd";
      showToast(total ? subject + " has " + total.toLocaleString("en-IN") + " L recorded today." : "No milk yield has been recorded for " + subject + " today.");
      return true;
    }
    if (intents.expense.test(normalized) || /cost|payment|खर्च|ವೆಚ್ಚ/.test(normalized)) {
      const total = totalFor("expense", dateOffset(0));
      showToast(total ? "You’ve recorded ₹" + formatCurrency(total) + " in farm expenses today." : "No farm expenses have been recorded today.");
      return true;
    }
    if (intents.health.test(normalized) || /follow.?up|फॉलो.?अप|ಮರುಪರಿಶೀಲನೆ/.test(normalized)) {
      const items = records.filter(function (record) {
        return record.type === "health" && (!animal || record.animalId === animal.id);
      });
      showToast(items.length ? items.length + " health update" + (items.length === 1 ? "" : "s") + " on record. See Worth following up." : "No health updates are on record for " + (animal ? animal.name : "your herd") + ".");
      return true;
    }
    showToast("Try asking about today's milk, expenses, or an animal's health.");
    return true;
  }

  function parseRecord(text) {
    const normalized = text.toLocaleLowerCase();
    const animal = findAnimal(text);
    const amount = findAmount(text);
    const date = dateOffset(0);
    const time = new Date().toTimeString().slice(0, 5);
    let record;

    if (intents.expense.test(normalized)) {
      if (amount == null) {
        showToast("I heard an expense. Please include the amount, like “spent 1,800 rupees on feed.”");
        return false;
      }
      const categoryMatch = normalized.match(/(?:on|for)\s+(?:the\s+)?([a-z][a-z -]{1,24})/i);
      const category = categoryMatch ? categoryMatch[1].trim().replace(/\s+(today|yesterday|this morning|this evening).*$/i, "") : (/feed|fodder|चारा|ಮೇವು/.test(normalized) ? "Feed" : "Farm");
      record = { id: createId(), type: "expense", date: date, time: time, category: titleCase(category), amount: amount, description: titleCase(category) + " purchase", source: "voice" };
    } else if (intents.milk.test(normalized)) {
      if (amount == null) {
        showToast("I heard a milk update. Please include the litres, like “Lakshmi gave five litres.”");
        return false;
      }
      record = { id: createId(), type: "milk", date: date, time: time, animalId: animal ? animal.id : null, amount: amount, unit: "L", description: "Milk yield", source: "voice" };
    } else if (intents.health.test(normalized)) {
      if (!animal) {
        showToast("I heard an animal-health update. Please say the animal’s name so I can link it.");
        return false;
      }
      record = { id: createId(), type: "health", date: date, time: time, animalId: animal.id, description: text.trim(), followUp: /vet|treatment|medicine|fever|vaccin|sick|injur|pain|डॉक्टर|दवा|बुखार|टीका|बीमार|चोट|दर्द|ವೈದ್ಯ|ಔಷಧಿ|ಜ್ವರ|ಲಸಿಕೆ|ಅನಾರೋಗ್ಯ|ನೋವು|ಗಾಯ/.test(normalized), source: "voice" };
    } else {
      record = { id: createId(), type: "note", date: date, time: time, description: text.trim(), source: "voice" };
    }
    records.unshift(record);
    saveJson(RECORDS_KEY, records);
    queueRecordForSync(record);
    render();
    const linked = animal ? " for " + animal.name : "";
    showToast(record.type === "milk" ? "Milk yield saved" + linked + "." : record.type === "expense" ? "Expense saved: ₹" + formatCurrency(amount) + "." : record.type === "health" ? "Health update saved for " + animal.name + "." : "Farm note saved.");
    return true;
  }

  function titleCase(value) {
    return value.replace(/\b[a-z]/g, function (letter) { return letter.toUpperCase(); });
  }

  function processInput(rawText) {
    const text = rawText.trim();
    if (!text) {
      showToast("Say or type a farm update to get started.");
      return;
    }
    if (isQuestion(text)) {
      answerQuestion(text);
      return;
    }
    parseRecord(text);
  }

  function setRecordingState(active, status) {
    listening = active;
    elements.speakButton.classList.toggle("recording", active);
    elements.speakLabel.textContent = active ? "Stop & transcribe" : "Speak";
    elements.voiceStatus.textContent = status;
  }

  function audioFilename(mimeType) {
    if (mimeType.indexOf("mp4") !== -1) return "recording.mp4";
    if (mimeType.indexOf("ogg") !== -1) return "recording.ogg";
    if (mimeType.indexOf("wav") !== -1) return "recording.wav";
    return "recording.webm";
  }

  async function transcribeWithCartesia(blob) {
    if (!blob.size) {
      elements.voiceStatus.textContent = "No audio was captured. Tap Speak and try again.";
      return;
    }
    if (blob.size > 20 * 1024 * 1024) {
      elements.voiceStatus.textContent = "That recording is too large. Please try a shorter voice note.";
      showToast("Recording must be shorter than 20 MB.");
      return;
    }
    setRecordingState(false, "Sending your recording to Cartesia…");
    const formData = new FormData();
    formData.append("language", elements.language.value);
    formData.append("file", blob, audioFilename(blob.type));
    try {
      const response = await window.fetch("/api/stt", { method: "POST", body: formData });
      let result;
      try {
        result = await response.json();
      } catch (error) {
        throw new Error("The farm server returned an unreadable transcription response.");
      }
      if (!response.ok) throw new Error(result.error || "Speech transcription failed.");
      if (typeof result.text !== "string" || !result.text.trim()) {
        throw new Error("Cartesia did not return a transcript. Try speaking again.");
      }
      elements.voiceStatus.textContent = "Heard: " + result.text;
      processInput(result.text);
    } catch (error) {
      console.error("Cartesia transcription failed.", error);
      elements.voiceStatus.textContent = error.message;
      showToast(error.message);
    }
  }

  async function startCartesiaRecording() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) {
      if (recognitionApi) {
        elements.voiceStatus.textContent = "Audio recording unavailable; using browser speech recognition.";
        startBrowserRecognition();
      } else {
        elements.voiceStatus.textContent = "Audio recording is unavailable in this browser.";
        showToast("Open MilkCheck on localhost or HTTPS and allow microphone access.");
      }
      return;
    }
    try {
      recordingStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const supportedTypes = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"];
      const mimeType = supportedTypes.find(function (type) {
        return window.MediaRecorder.isTypeSupported(type);
      });
      mediaRecorder = mimeType ? new window.MediaRecorder(recordingStream, { mimeType: mimeType }) : new window.MediaRecorder(recordingStream);
      audioChunks = [];
      mediaRecorder.ondataavailable = function (event) {
        if (event.data && event.data.size) audioChunks.push(event.data);
      };
      mediaRecorder.onerror = function (event) {
        console.error("Microphone recording failed.", event.error);
        setRecordingState(false, "Microphone recording failed. Check your permissions and try again.");
        showToast("Could not record audio. Check microphone permissions.");
      };
      mediaRecorder.onstop = function () {
        const blob = new Blob(audioChunks, { type: mediaRecorder.mimeType || "audio/webm" });
        if (recordingStream) {
          recordingStream.getTracks().forEach(function (track) { track.stop(); });
          recordingStream = null;
        }
        mediaRecorder = null;
        audioChunks = [];
        transcribeWithCartesia(blob);
      };
      mediaRecorder.start();
      setRecordingState(true, "Listening in " + recognitionLanguages[elements.language.value] + " — tap to finish");
    } catch (error) {
      console.error("Could not start Cartesia audio recording.", error);
      if (recordingStream) {
        recordingStream.getTracks().forEach(function (track) { track.stop(); });
        recordingStream = null;
      }
      mediaRecorder = null;
      setRecordingState(false, "Microphone access was blocked or unavailable.");
      showToast("Allow microphone access in your browser settings, then try again.");
    }
  }

  function stopCartesiaRecording() {
    if (mediaRecorder && mediaRecorder.state === "recording") mediaRecorder.stop();
  }

  function updateRecognitionLanguage() {
    if (recognition) recognition.lang = elements.language.value;
    elements.voiceStatus.textContent = "Listening in " + recognitionLanguages[elements.language.value];
  }

  function startBrowserRecognition() {
    if (!recognitionApi) {
      elements.voiceStatus.textContent = "Voice recognition isn’t available in this browser.";
      showToast("Try Chrome for voice input, or type the same farm update below.");
      return;
    }
    recognition = new recognitionApi();
    recognition.lang = elements.language.value;
    recognition.interimResults = true;
    recognition.continuous = false;
    recognition.onstart = function () {
      listening = true;
      elements.speakButton.classList.add("recording");
      elements.speakLabel.textContent = "Listening…";
      elements.voiceStatus.textContent = "Listening in " + recognitionLanguages[elements.language.value];
    };
    recognition.onresult = function (event) {
      let finalText = "";
      let interimText = "";
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index];
        if (result.isFinal) finalText += result[0].transcript;
        else interimText += result[0].transcript;
      }
      elements.transcript.value = finalText || interimText;
      if (finalText) {
        elements.voiceStatus.textContent = "Got it — saving your update…";
        processInput(finalText);
        elements.transcript.value = "";
      }
    };
    recognition.onerror = function (event) {
      const messages = {
        "not-allowed": "Microphone access is blocked. Allow it in your browser settings.",
        "no-speech": "I didn’t hear anything. Tap Speak and try again.",
        "network": "Speech recognition needs an internet connection in this browser."
      };
      elements.voiceStatus.textContent = messages[event.error] || "Voice input stopped. You can try again.";
      if (event.error !== "no-speech") showToast(elements.voiceStatus.textContent);
    };
    recognition.onend = function () {
      listening = false;
      elements.speakButton.classList.remove("recording");
      elements.speakLabel.textContent = "Speak";
      if (elements.voiceStatus.textContent.indexOf("Listening") === 0) elements.voiceStatus.textContent = "Tap to start talking";
    };
    try {
      recognition.start();
    } catch (error) {
      console.error("Could not start speech recognition.", error);
      elements.voiceStatus.textContent = "Voice input couldn't start. Try again or type below.";
      showToast("Could not start voice input. Check microphone permissions.");
    }
  }

  function startListening() {
    if (cartesiaConfigured) startCartesiaRecording();
    else startBrowserRecognition();
  }

  elements.speakButton.addEventListener("click", function () {
    if (listening && mediaRecorder) stopCartesiaRecording();
    else if (listening && recognition) recognition.stop();
    else startListening();
  });
  elements.language.addEventListener("change", function () {
    if (recognition) recognition.lang = elements.language.value;
  });
  document.getElementById("entry-form").addEventListener("submit", function (event) {
    event.preventDefault();
    processInput(elements.transcript.value);
    elements.transcript.value = "";
  });
  document.getElementById("view-all").addEventListener("click", function () {
    showAllActivity = !showAllActivity;
    renderActivity();
  });
  document.getElementById("reset-data").addEventListener("click", function () {
    records = seedRecords();
    animals = animalDefaults.slice();
    pendingRecords = [];
    pendingAnimals = [];
    saveJson(RECORDS_KEY, records);
    saveJson(ANIMALS_KEY, animals);
    showAllActivity = false;
    render();
    showToast("Demo farm records restored.");
    if (serverConnected) {
      apiRequest("/api/reset", { method: "POST", body: JSON.stringify({ animals: animals, records: records }) })
        .then(function () { setSyncStatus("Synced to farm database", true); })
        .catch(function (error) {
          console.error("Could not reset farm server data.", error);
          setSyncStatus("Saved here · sync needs attention", false);
          showToast("Demo data reset here, but server reset failed: " + error.message);
        });
    }
  });
  document.getElementById("add-animal").addEventListener("click", function () {
    const name = window.prompt("What is your animal’s name?");
    if (name === null) return;
    const cleanName = name.trim();
    if (!cleanName) {
      showToast("Please enter a name for your animal.");
      return;
    }
    if (animals.some(function (animal) { return animal.name.toLocaleLowerCase() === cleanName.toLocaleLowerCase(); })) {
      showToast(cleanName + " is already in your herd.");
      return;
    }
    const animal = { id: createId(), name: cleanName, breed: "Farm animal", color: "tone-" + (animals.length % 3) };
    animals.push(animal);
    saveJson(ANIMALS_KEY, animals);
    queueAnimalForSync(animal);
    render();
    showToast(cleanName + " added to your herd.");
  });

  setDateLabels();
  render();
  if (!recognitionApi) {
    elements.voiceStatus.textContent = "Voice recognition unavailable here — type a farm update below.";
  }
  window.fetch("/api/stt/status")
    .then(function (response) {
      if (!response.ok) throw new Error("Could not check the Cartesia configuration.");
      return response.json();
    })
    .then(function (status) {
      cartesiaConfigured = status.configured === true;
      if (cartesiaConfigured) {
        elements.voiceStatus.textContent = "Cartesia voice is ready — select a language and tap Speak";
      } else if (recognitionApi) {
        elements.voiceStatus.textContent = "Cartesia key not set — using browser speech recognition";
      } else {
        elements.voiceStatus.textContent = "Cartesia key not set — add it to .env to enable voice input";
      }
    })
    .catch(function (error) {
      console.warn("Could not check Cartesia configuration.", error);
      elements.voiceStatus.textContent = recognitionApi
        ? "Cartesia status unavailable — browser speech recognition is available"
        : "Cartesia status unavailable — type a farm update below";
    });
  syncWithServer();
}());
