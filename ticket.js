(() => {
  const STORAGE_KEY = "nexgate_tickets_v1";
  const COLLECTION_NAME = "tickets";
  const STATUS_PENDING = "Chờ xử lý";
  const STATUS_PROCESSING = "Đang xử lý";
  const STATUS_RESOLVED = "Đã xử lý";
  const STATUS_CLOSED = "Đã đóng";

  const CATEGORY_LABELS = {
    order: "Lỗi đơn hàng / mã acc",
    card: "Nạp thẻ chậm duyệt / sai mệnh giá",
    balance: "Kiểm tra số dư",
    other: "Khác",
  };

  const VALID_STATUSES = new Set([
    STATUS_PENDING,
    STATUS_PROCESSING,
    STATUS_RESOLVED,
    STATUS_CLOSED,
  ]);

  const state = {
    tickets: [],
    activeFilter: "ALL",
    searchQuery: "",
    unsubscribe: null,
  };

  function escapeHtml(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }

  function normalizeTicket(raw) {
    if (!raw || typeof raw !== "object") return null;
    const id = String(raw.id || "").trim();
    const message = String(raw.message || "").trim();
    if (!id || !message) return null;

    const status = VALID_STATUSES.has(raw.status) ? raw.status : STATUS_PENDING;
    const category = Object.prototype.hasOwnProperty.call(CATEGORY_LABELS, raw.category)
      ? raw.category
      : "other";

    return {
      id,
      user: String(raw.user || "Khách").trim() || "Khách",
      ref: String(raw.ref || "").trim(),
      category,
      message,
      status,
      createdAt: String(raw.createdAt || new Date().toISOString()),
      updatedAt: String(raw.updatedAt || raw.createdAt || new Date().toISOString()),
      replies: Array.isArray(raw.replies)
        ? raw.replies
            .filter((item) => item && typeof item === "object" && String(item.body || "").trim())
            .map((item) => ({
              id: String(item.id || ""),
              author: String(item.author || "Hỗ trợ").trim() || "Hỗ trợ",
              role: item.role === "admin" ? "admin" : "user",
              body: String(item.body || "").trim(),
              createdAt: String(item.createdAt || new Date().toISOString()),
            }))
        : [],
    };
  }

  function readLocalTickets() {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.map(normalizeTicket).filter(Boolean);
    } catch {
      return [];
    }
  }

  function writeLocalTickets(tickets) {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(tickets));
    } catch {
      return;
    }
  }

  function mergeTicketLists(primary, secondary) {
    const map = new Map();
    [...secondary, ...primary].forEach((item) => {
      const normalized = normalizeTicket(item);
      if (!normalized) return;
      const existing = map.get(normalized.id);
      if (!existing) {
        map.set(normalized.id, normalized);
        return;
      }
      const existingTime = Date.parse(existing.updatedAt || existing.createdAt) || 0;
      const nextTime = Date.parse(normalized.updatedAt || normalized.createdAt) || 0;
      map.set(normalized.id, nextTime >= existingTime ? normalized : existing);
    });

    return Array.from(map.values()).sort(
      (a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0)
    );
  }

  function getFirestoreClient() {
    const candidate = window.nexgateDb || window.db || window.firestoreDb || null;
    if (candidate && typeof candidate.collection === "function") {
      return candidate;
    }
    return null;
  }

  function getCurrentUserLabel() {
    const selectors = [
      "[data-current-user]",
      "#current-username",
      ".current-username",
      "[data-user-name]",
    ];
    for (const selector of selectors) {
      const node = document.querySelector(selector);
      const text = (node?.textContent || node?.getAttribute("data-current-user") || "").trim();
      if (text) return text;
    }
    return "Khách";
  }

  function generateId(prefix) {
    const randomPart = Math.random().toString(36).slice(2, 6).toUpperCase();
    const timePart = Date.now().toString(36).toUpperCase();
    return `${prefix}${timePart}${randomPart}`;
  }

  function formatTimestamp(isoString) {
    const date = new Date(isoString);
    if (Number.isNaN(date.getTime())) return isoString;
    return date.toLocaleString("vi-VN", { hour12: false });
  }

  async function persistTicket(ticket) {
    const normalized = normalizeTicket(ticket);
    if (!normalized) return;

    state.tickets = mergeTicketLists([normalized], state.tickets);
    writeLocalTickets(state.tickets);
    renderTickets();

    const db = getFirestoreClient();
    if (!db) return;

    try {
      await db.collection(COLLECTION_NAME).doc(normalized.id).set(normalized, { merge: true });
    } catch {
      return;
    }
  }

  function bindRealtimeSync() {
    const db = getFirestoreClient();
    if (!db || typeof db.collection !== "function") return;

    if (typeof state.unsubscribe === "function") {
      state.unsubscribe();
      state.unsubscribe = null;
    }

    try {
      state.unsubscribe = db
        .collection(COLLECTION_NAME)
        .orderBy("createdAt", "desc")
        .onSnapshot(
          (snapshot) => {
            const remoteTickets = [];
            snapshot.forEach((doc) => {
              const normalized = normalizeTicket({ id: doc.id, ...doc.data() });
              if (normalized) remoteTickets.push(normalized);
            });
            state.tickets = mergeTicketLists(remoteTickets, readLocalTickets());
            writeLocalTickets(state.tickets);
            renderTickets();
          },
          () => {
            return;
          }
        );
    } catch {
      return;
    }
  }

  function getFilteredTickets() {
    const keyword = state.searchQuery.trim().toLowerCase();
    return state.tickets.filter((ticket) => {
      const matchesStatus =
        state.activeFilter === "ALL" || ticket.status === state.activeFilter;
      if (!matchesStatus) return false;

      if (!keyword) return true;
      const haystack = [
        ticket.id,
        ticket.user,
        ticket.ref,
        ticket.message,
        ticket.status,
        CATEGORY_LABELS[ticket.category] || "",
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(keyword);
    });
  }

  function renderReplies(replies) {
    if (!replies.length) return "";
    return `
      <div class="ticket-replies">
        ${replies
          .map(
            (reply) => `
              <div class="ticket-reply ticket-reply--${escapeHtml(reply.role)}">
                <div class="ticket-reply__meta">
                  <strong>${escapeHtml(reply.author)}</strong>
                  <span>${escapeHtml(formatTimestamp(reply.createdAt))}</span>
                </div>
                <p class="ticket-reply__body">${escapeHtml(reply.body)}</p>
              </div>
            `
          )
          .join("")}
      </div>
    `;
  }

  function renderTickets() {
    const container = document.getElementById("ticket-list");
    if (!container) return;

    const items = getFilteredTickets();
    if (!items.length) {
      container.innerHTML = '<p class="ticket-empty">Không có ticket phù hợp.</p>';
      return;
    }

    container.innerHTML = items
      .map(
        (ticket) => `
          <article class="ticket-card" data-ticket-id="${escapeHtml(ticket.id)}">
            <header class="ticket-card__header">
              <div class="ticket-card__title">
                <span class="ticket-card__id">#${escapeHtml(ticket.id)}</span>
                <span class="ticket-card__status">${escapeHtml(ticket.status)}</span>
              </div>
              <time class="ticket-card__time">${escapeHtml(formatTimestamp(ticket.createdAt))}</time>
            </header>
            <div class="ticket-card__meta">
              <span>Danh mục: ${escapeHtml(CATEGORY_LABELS[ticket.category] || ticket.category)}</span>
              <span>Người gửi: ${escapeHtml(ticket.user)}</span>
              ${ticket.ref ? `<span>Mã tham chiếu: ${escapeHtml(ticket.ref)}</span>` : ""}
            </div>
            <p class="ticket-card__message">${escapeHtml(ticket.message)}</p>
            ${renderReplies(ticket.replies)}
            <form class="ticket-reply-form" data-reply-form="${escapeHtml(ticket.id)}">
              <input
                type="text"
                name="replyBody"
                required
                placeholder="Nhập phản hồi..."
                aria-label="Nhập phản hồi"
              />
              <select name="nextStatus" aria-label="Trạng thái ticket">
                <option value="${STATUS_PENDING}" ${ticket.status === STATUS_PENDING ? "selected" : ""}>${STATUS_PENDING}</option>
                <option value="${STATUS_PROCESSING}" ${ticket.status === STATUS_PROCESSING ? "selected" : ""}>${STATUS_PROCESSING}</option>
                <option value="${STATUS_RESOLVED}" ${ticket.status === STATUS_RESOLVED ? "selected" : ""}>${STATUS_RESOLVED}</option>
                <option value="${STATUS_CLOSED}" ${ticket.status === STATUS_CLOSED ? "selected" : ""}>${STATUS_CLOSED}</option>
              </select>
              <button type="submit">Gửi phản hồi</button>
            </form>
          </article>
        `
      )
      .join("");
  }

  function handleCreateSubmit(event) {
    event.preventDefault();
    const form = event.currentTarget;
    if (!(form instanceof HTMLFormElement)) return;

    const refInput = document.getElementById("ticket-order-ref");
    const catInput = document.getElementById("ticket-category");
    const msgInput = document.getElementById("ticket-message");

    const message = (msgInput?.value || "").trim();
    if (!message) return;

    const now = new Date().toISOString();
    const ticket = normalizeTicket({
      id: generateId("TK"),
      user: getCurrentUserLabel(),
      ref: (refInput?.value || "").trim(),
      category: catInput?.value || "other",
      message,
      status: STATUS_PENDING,
      createdAt: now,
      updatedAt: now,
      replies: [],
    });

    if (!ticket) return;
    persistTicket(ticket);
    form.reset();
  }

  function handleListSubmit(event) {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || !form.matches("[data-reply-form]")) return;
    event.preventDefault();

    const ticketId = form.getAttribute("data-reply-form");
    const current = state.tickets.find((item) => item.id === ticketId);
    if (!current) return;

    const bodyInput = form.elements.namedItem("replyBody");
    const statusInput = form.elements.namedItem("nextStatus");
    const replyBody = String(bodyInput?.value || "").trim();
    if (!replyBody) return;

    const nextStatus = VALID_STATUSES.has(statusInput?.value)
      ? statusInput.value
      : current.status;

    const now = new Date().toISOString();
    const updated = normalizeTicket({
      ...current,
      status: nextStatus,
      updatedAt: now,
      replies: [
        ...current.replies,
        {
          id: generateId("RP"),
          author: getCurrentUserLabel(),
          role: "user",
          body: replyBody,
          createdAt: now,
        },
      ],
    });

    if (!updated) return;
    persistTicket(updated);
    form.reset();
  }

  function bindFilters() {
    document.querySelectorAll("[data-ticket-filter]").forEach((button) => {
      button.addEventListener("click", () => {
        const value = button.getAttribute("data-ticket-filter") || "ALL";
        state.activeFilter = value;
        document.querySelectorAll("[data-ticket-filter]").forEach((el) => {
          el.classList.toggle("is-active", el === button);
        });
        renderTickets();
      });
    });

    const searchInput = document.getElementById("ticket-search");
    if (searchInput) {
      searchInput.addEventListener("input", () => {
        state.searchQuery = searchInput.value || "";
        renderTickets();
      });
    }
  }

  function exposeApi() {
    const existing = window.NexGateTickets && typeof window.NexGateTickets === "object"
      ? window.NexGateTickets
      : {};

    window.NexGateTickets = {
      ...existing,
      list: () => state.tickets.slice(),
      create: (payload) => {
        const now = new Date().toISOString();
        const ticket = normalizeTicket({
          id: generateId("TK"),
          user: getCurrentUserLabel(),
          status: STATUS_PENDING,
          createdAt: now,
          updatedAt: now,
          replies: [],
          ...payload,
        });
        if (!ticket) return null;
        persistTicket(ticket);
        return ticket;
      },
      setStatus: (ticketId, status) => {
        if (!VALID_STATUSES.has(status)) return false;
        const current = state.tickets.find((item) => item.id === ticketId);
        if (!current) return false;
        persistTicket({
          ...current,
          status,
          updatedAt: new Date().toISOString(),
        });
        return true;
      },
      refresh: () => {
        state.tickets = mergeTicketLists(readLocalTickets(), state.tickets);
        writeLocalTickets(state.tickets);
        renderTickets();
        bindRealtimeSync();
      },
    };
  }

  document.addEventListener("DOMContentLoaded", () => {
    state.tickets = readLocalTickets();
    exposeApi();
    bindFilters();
    renderTickets();
    bindRealtimeSync();

    const createForm = document.getElementById("ticket-create-form");
    if (createForm) {
      createForm.addEventListener("submit", handleCreateSubmit);
    }

    const listContainer = document.getElementById("ticket-list");
    if (listContainer) {
      listContainer.addEventListener("submit", handleListSubmit);
    }
  });
})();
