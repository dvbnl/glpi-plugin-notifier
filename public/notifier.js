/**
 * Notifier plugin — bell widget. setup.php decides which interfaces load
 * this at all, so there is no runtime interface guard here.
 */
(function() {
    'use strict';

    var LS_COLLAPSED_KEY = 'notifier:collapsed';
    var LS_TAB_KEY       = 'notifier:tab';
    var LS_POS_KEY       = 'notifier:pos';
    var DRAG_THRESHOLD   = 6;
    var BELL_MARGIN      = 20;
    var GRID_STEP        = 80;
    var swallowNextClick = false;

    // Backoff ceiling for a session where nothing changes.
    var MAX_IDLE_FACTOR  = 8;
    var SEARCH_DEBOUNCE  = 300;

    // document.currentScript is null once we run from a DOMContentLoaded callback.
    var SELF_SRC = (function() {
        if (document.currentScript && document.currentScript.src) {
            return document.currentScript.src;
        }
        var tag = document.querySelector('script[src*="notifier.js"]');
        return tag ? tag.src : '';
    })();

    var BASE_URL     = null;
    var TOKEN        = null;
    var pollTimer    = null;
    var pollInFlight = false;
    var reloadQueued = false;
    var idleFactor   = 1;
    var feedEtag     = null;
    var feedKey      = '';
    var audioCtx     = null;
    var baseTitle    = null;
    var highWaterId  = null;
    // One failed poll is a hiccup, not an outage; only say so after two.
    var failedPolls  = 0;

    var PREF_TYPES = [
        { slug: 'ticket',      typeLabelKey: 'typeTicket',      direct: 'notify_ticket_direct',      group: 'notify_ticket_group',      entity: 'notify_ticket_entity' },
        { slug: 'change',      typeLabelKey: 'typeChange',      direct: 'notify_change_direct',      group: 'notify_change_group',      entity: 'notify_change_entity' },
        { slug: 'problem',     typeLabelKey: 'typeProblem',     direct: 'notify_problem_direct',     group: 'notify_problem_group',     entity: 'notify_problem_entity' },
        { slug: 'projecttask', typeLabelKey: 'typeProjectTask', direct: 'notify_projecttask_direct', group: 'notify_projecttask_group', entity: null }
    ];

    // Hydrated by ajax/boot.php before first paint.
    var T = {
        today:               'Today',
        yesterday:           'Yesterday',
        earlier:             'Earlier',
        undo:                'Undo',
        marked:              'Marked as read',
        mentions:            'Mentions',
        allTypes:            'All types',
        readOnOpen:          'Mark as read on open',
        readOnOpenHint:      'Turn this off to keep notifications unread when you open an item.',
        density:             'Display density',
        compact:             'Compact',
        comfortable:         'Comfortable',
        more:                'More actions',
        customTime:          'Choose a time within 7 days',
        matching:            'Mark all matches as read',
        filterEmpty:         'No matching notifications',
        filterHint:          'Change the filter or search term.',
        densityHint:         'Choose the spacing between notifications on this device.',
        notifications:       'Notifications',
        markAllRead:         'Mark all as read',
        markAsRead:          'Mark as read',
        markAsUnread:        'Mark as unread',
        noNotifications:     'No notifications',
        noNotificationsHint: "You're all caught up.",
        noResults:           'Nothing matches your search',
        noResultsHint:       'Try a different word, or clear the search box.',
        minimize:            'Minimize',
        dragHint:            'Drag to move',
        expand:              'Expand notifications',
        tabAll:              'All',
        tabUnread:           'Unread',
        settings:            'Settings',
        preferencesTitle:    'Notification preferences',
        preferencesIntro:    'Choose which updates you want to receive.',
        colDirect:           'Assigned to me',
        colGroup:            'Assigned to my group',
        colEntity:           'New in my entities',
        entityHint:          'Entity updates are new items created in an entity you have technician rights in, even before anyone is assigned.',
        typeTicket:          'Tickets',
        typeChange:          'Changes',
        typeProblem:         'Problems',
        typeProjectTask:     'Project tasks',
        save:                'Save',
        cancel:              'Cancel',
        saved:               'Preferences saved',
        close:               'Close',
        groupedUpdates:      '{n} updates',
        expandGroup:         'Show all updates',
        collapseGroup:       'Hide updates',
        search:              'Search',
        searchPlaceholder:   'Search notifications',
        clearSearch:         'Clear search',
        loadMore:            'Load more',
        loading:             'Loading',
        refresh:             'Refresh',
        offline:             'Reconnecting',
        snooze:              'Snooze',
        snooze1h:            'For 1 hour',
        snooze3h:            'For 3 hours',
        snoozeTomorrow:      'Until tomorrow morning',
        snoozed:             'Snoozed',
        quickActions:        'Quick actions',
        actionTake:          'Assign to me',
        actionStatus:        'Change status',
        actionFollowup:      'Reply',
        followupPlaceholder: 'Write a short reply…',
        send:                'Send',
        actionDone:          'Done',
        actionFailed:        'That did not work',
        actionForbidden:     'You are not allowed to do that',
        sectionTypes:        'Which items',
        sectionEvents:       'Which events',
        sectionDelivery:     'How to be alerted',
        eventsIntro:         'Turn off the event types you never want to see in the bell.',
        desktopEnabled:      'Desktop notifications',
        desktopHint:         'Show a system notification when something new arrives.',
        soundEnabled:        'Play a sound',
        soundHint:           'A short chime when a new notification arrives.',
        permissionDenied:    'Your browser blocked notifications for this site.',
        newNotification:     'New notification',
        andOthers:           '{name} and {n} others',
        tabNotes:            'Reminders',
        notePlaceholder:     'What still needs doing?',
        noteNew:             'New task',
        noteWhen:            'Remind me at',
        noteIn1h:            'In 1 hour',
        noteTomorrow:        'Tomorrow 9:00',
        noteAdd:             'Add',
        noteEmpty:           'Nothing on your list',
        noteEmptyHint:       'Jot something down and it will find you here.',
        noteDone:            'Mark as done',
        noteUndo:            'Not done yet',
        noteDelete:          'Delete',
        noteOverdue:         'Due',
        noteReminder:        'Reminder',
        remind:              'Create reminder',
        remindNoTime:        'No time, just add to my list',
        remindAdded:         'Added to your reminders',
        remindExisting:      'Already on your reminder list'
    };

    var CFG = {
        poll_interval:         30,
        list_limit:            25,
        quick_actions_enabled: true,
        snooze_enabled:        true,
        entity_watch_enabled:  true,
        bell_color:            '',
        statuses:              {}
    };

    var EVENTS = [];

    var state = {
        items:        [],
        unread:       0,
        unreadGroups: 0,
        total:        0,
        loaded:       0,
        tab:          loadTab(),
        search:       '',
        type:         '',
        drafts:       new Map(),
        expanded:     new Set(),
        prefs:        {},
        notes:        [],
        notesDue:     0,
        position:     null,
        loading:      false,
        offline:      false
    };

    // ------------------------------------------------------------------ utils

    // Our own <script src> is the only reliable anchor: GLPI serves the
    // plugin from plugins/ or marketplace/ depending on the install.
    function resolveBaseUrl() {
        var match = SELF_SRC.match(/^(.*?)\/(?:public|js)\/notifier\.js(?:[?#]|$)/);
        if (match) {
            return match[1];
        }

        var root = (window.CFG_GLPI && window.CFG_GLPI.root_doc) || '';
        return root + '/plugins/notifier';
    }

    function escapeHtml(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function t(key, vars) {
        var value = T[key] != null ? String(T[key]) : key;
        if (vars) {
            Object.keys(vars).forEach(function(name) {
                value = value.split('{' + name + '}').join(String(vars[name]));
            });
        }
        return value;
    }

    function isSameOrigin(url) {
        try {
            return new URL(url, window.location.href).origin === window.location.origin;
        } catch (e) {
            return false;
        }
    }

    function timeAgo(epochSeconds) {
        if (!epochSeconds) return '';
        var diff = Math.max(0, (Date.now() / 1000) - epochSeconds);
        if (diff < 60)    return Math.floor(diff) + 's';
        if (diff < 3600)  return Math.floor(diff / 60) + 'm';
        if (diff < 86400) return Math.floor(diff / 3600) + 'h';
        if (diff < 2592000) return Math.floor(diff / 86400) + 'd';
        return Math.floor(diff / 2592000) + 'mo';
    }

    function initialsOf(name) {
        var parts = String(name || '').trim().split(/\s+/).filter(Boolean);
        if (!parts.length) return '';
        if (parts.length === 1) return parts[0].substring(0, 2).toUpperCase();
        return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
    }

    // Stable per person, so a colleague keeps their colour everywhere.
    function hueOf(name) {
        var hash = 0;
        var str  = String(name || '');
        for (var i = 0; i < str.length; i++) {
            hash = (hash * 31 + str.charCodeAt(i)) % 360;
        }
        return hash;
    }

    function loadTab() {
        try {
            var stored = localStorage.getItem(LS_TAB_KEY);
            return (stored === 'all' || stored === 'notes') ? stored : 'unread';
        } catch (e) { return 'unread'; }
    }

    function saveTab(tab) {
        try { localStorage.setItem(LS_TAB_KEY, tab); } catch (e) { /* ignore */ }
    }

    function isStoredCollapsed() {
        try { return localStorage.getItem(LS_COLLAPSED_KEY) === '1'; } catch (e) { return false; }
    }

    function wrap() {
        return document.querySelector('.notifier-bell-wrap');
    }

    // ------------------------------------------------------------------ api

    function apiUrl(path, params) {
        var url = BASE_URL + '/ajax/' + path;
        if (params) {
            var qs = new URLSearchParams();
            Object.keys(params).forEach(function(k) {
                if (params[k] !== undefined && params[k] !== null && params[k] !== '') {
                    qs.append(k, params[k]);
                }
            });
            var query = qs.toString();
            if (query) url += '?' + query;
        }
        return url;
    }

    function request(path, params, extraHeaders) {
        var headers = { 'X-Requested-With': 'XMLHttpRequest' };
        if (TOKEN) headers['X-Notifier-Token'] = TOKEN;
        if (extraHeaders) {
            Object.keys(extraHeaders).forEach(function(k) { headers[k] = extraHeaders[k]; });
        }
        return fetch(apiUrl(path, params), {
            credentials: 'same-origin',
            headers: headers
        });
    }

    /** A rotated session invalidates the boot token; re-boot and replay. */
    function call(path, params) {
        return request(path, params).then(function(response) {
            if (response.status === 403) {
                return refreshToken().then(function() {
                    return request(path, params).then(readJson);
                });
            }
            return readJson(response);
        });
    }

    function readJson(response) {
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return response.json().then(function(data) {
            if (data && data.success === false) throw new Error(data.error || 'failed');
            return data;
        });
    }

    function refreshToken() {
        return request('boot.php').then(readJson).then(function(data) {
            if (data && data.token) TOKEN = data.token;
        });
    }

    // ------------------------------------------------------------------ alerts

    function desktopAllowed() {
        return !!state.prefs.desktop_enabled
            && 'Notification' in window
            && window.Notification.permission === 'granted';
    }

    function showDesktop(items) {
        if (!desktopAllowed() || !items.length) return;

        // One popup per batch: a fan-out can produce a dozen rows at once.
        var primary = items[0];
        var title = primary.title || T.newNotification;
        if (primary.items_id && title.indexOf('#' + primary.items_id) === -1) {
            title = primary.itemtype + ' #' + primary.items_id + ' · ' + title;
        }
        var body    = items.length > 1
            ? t('groupedUpdates', { n: items.length }) + ' · ' + primary.message
            : (primary.actor_name ? primary.actor_name + ' — ' + primary.message : primary.message);

        try {
            var note = new window.Notification(title, {
                body: body,
                tag:  'notifier-bell',
                icon: (window.CFG_GLPI && window.CFG_GLPI.root_doc)
                    ? window.CFG_GLPI.root_doc + '/plugins/notifier/pics/Notifier-Logo.png'
                    : undefined
            });
            note.onclick = function() {
                window.focus();
                if (primary.url && isSameOrigin(primary.url)) window.location.href = primary.url;
                note.close();
            };
        } catch (e) { /* the OS refused; the in-page bell still works */ }
    }

    // Synthesised, not shipped: no binary asset and nothing for a CSP to block.
    function playChime() {
        if (!state.prefs.sound_enabled) return;
        var Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return;

        try {
            if (!audioCtx) audioCtx = new Ctx();
            if (audioCtx.state === 'suspended') audioCtx.resume();

            [[880, 0], [1320, 0.09]].forEach(function(pair) {
                var osc  = audioCtx.createOscillator();
                var gain = audioCtx.createGain();
                var at   = audioCtx.currentTime + pair[1];

                osc.type = 'sine';
                osc.frequency.setValueAtTime(pair[0], at);
                gain.gain.setValueAtTime(0.0001, at);
                gain.gain.exponentialRampToValueAtTime(0.12, at + 0.01);
                gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.18);

                osc.connect(gain);
                gain.connect(audioCtx.destination);
                osc.start(at);
                osc.stop(at + 0.2);
            });
        } catch (e) { /* audio is a nicety, never a failure */ }
    }

    function announceArrivals(items) {
        var fresh = items.filter(function(item) {
            return !item.is_read && highWaterId !== null && item.id > highWaterId;
        });

        var maxId = items.reduce(function(acc, item) {
            return item.id > acc ? item.id : acc;
        }, highWaterId || 0);

        // First load only sets the baseline; no alert storm on page load.
        var isFirstLoad = highWaterId === null;
        highWaterId = maxId;
        if (isFirstLoad || !fresh.length) return;

        showDesktop(fresh);
        playChime();

        var bell = wrap();
        if (bell) {
            bell.classList.remove('has-arrival');
            void bell.offsetWidth;
            bell.classList.add('has-arrival');
        }
    }

    function syncDocumentTitle() {
        if (baseTitle === null) baseTitle = document.title;

        var stripped = document.title.replace(/^\(\d+\+?\)\s*/, '');
        if (stripped !== baseTitle) baseTitle = stripped;

        var count = state.unreadGroups;
        document.title = count > 0
            ? '(' + (count > 99 ? '99+' : count) + ') ' + baseTitle
            : baseTitle;
    }

    // ------------------------------------------------------------------ mount

    function buildBell() {
        var el = document.createElement('div');
        el.className = 'notifier-bell-wrap';
        try { el.classList.toggle('is-compact', localStorage.getItem('notifier:density') === 'compact'); } catch (e) {}
        var filters = { '': T.allTypes, Ticket: T.typeTicket, mention: T.mentions, Change: T.typeChange,
            Problem: T.typeProblem, ProjectTask: T.typeProjectTask };
        el.innerHTML = ''
            + '<button type="button" class="notifier-bell-btn" aria-label="' + escapeHtml(T.notifications) + '"'
            +   ' title="' + escapeHtml(T.dragHint) + '" aria-haspopup="dialog" aria-expanded="false">'
            +   '<i class="fas fa-bell" aria-hidden="true"></i>'
            +   '<span class="notifier-bell-badge" hidden>0</span>'
            + '</button>'
            + '<button type="button" class="notifier-bell-restore" aria-label="' + escapeHtml(T.expand) + '" title="' + escapeHtml(T.expand) + '">'
            +   '<i class="fas fa-chevron-left" aria-hidden="true"></i>'
            + '</button>'
            + '<div class="notifier-bell-panel" role="dialog" aria-label="' + escapeHtml(T.notifications) + '" hidden>'
            +   '<div class="notifier-bell-panel-header">'
            +     '<div class="notifier-bell-panel-titlebar">'
            +       '<span class="notifier-bell-panel-title">'
            +         escapeHtml(T.notifications)
            +         ' <span class="notifier-bell-panel-count">0</span>'
            +       '</span>'
            +       '<div class="notifier-bell-panel-tools">'
            +         '<span class="notifier-bell-offline" hidden role="status">'
            +           '<i class="fas fa-triangle-exclamation" aria-hidden="true"></i>'
            +           '<span>' + escapeHtml(T.offline) + '</span>'
            +         '</span>'
            +         '<button type="button" class="notifier-bell-minimize" title="' + escapeHtml(T.minimize) + '" aria-label="' + escapeHtml(T.minimize) + '">'
            +           '<i class="fas fa-minus" aria-hidden="true"></i>'
            +         '</button>'
            +       '</div>'
            +     '</div>'
            +     '<div class="notifier-tools">'
            +     '<div class="notifier-bell-search">'
            +       '<i class="fas fa-magnifying-glass" aria-hidden="true"></i>'
            +       '<input type="search" class="notifier-bell-search-input" autocomplete="off"'
            +         ' placeholder="' + escapeHtml(T.searchPlaceholder) + '"'
            +         ' aria-label="' + escapeHtml(T.search) + '">'
            +       '<button type="button" class="notifier-bell-search-clear" hidden'
            +         ' title="' + escapeHtml(T.clearSearch) + '" aria-label="' + escapeHtml(T.clearSearch) + '">'
            +         '<i class="fas fa-times" aria-hidden="true"></i>'
            +       '</button>'
            +     '</div>'
            +     '<select class="notifier-filter" aria-label="' + escapeHtml(T.allTypes) + '">'
            +       Object.keys(filters).map(function(key) {
                        return '<option value="' + key + '">' + escapeHtml(filters[key]) + '</option>';
                    }).join('')
            +     '</select></div>'
            +     '<div class="notifier-bell-tabs" role="tablist">'
            +       '<button type="button" class="notifier-bell-tab" data-tab="unread" role="tab" aria-selected="true">' + escapeHtml(T.tabUnread) + ' <span class="notifier-unread-count"></span></button>'
            +       '<button type="button" class="notifier-bell-tab" data-tab="all" role="tab" aria-selected="false">' + escapeHtml(T.tabAll) + '</button>'
            +       '<button type="button" class="notifier-bell-tab" data-tab="notes" role="tab" aria-selected="false">'
            +         escapeHtml(T.tabNotes) + ' <span class="notifier-bell-tab-count" hidden>0</span>'
            +       '</button>'
            +     '</div>'
            +   '</div>'
            +   '<div class="notifier-bell-panel-body">'
            +     '<div class="notifier-notes" hidden>'
            +       '<form class="notifier-notes-add">'
            +         '<input type="text" class="notifier-notes-input" maxlength="255"'
            +           ' placeholder="' + escapeHtml(T.notePlaceholder) + '"'
            +           ' aria-label="' + escapeHtml(T.noteNew) + '">'
            +         '<div class="notifier-notes-add-row">'
            +           '<input type="datetime-local" class="notifier-notes-when"'
            +             ' aria-label="' + escapeHtml(T.noteWhen) + '">'
            +           '<button type="button" class="notifier-notes-quick" data-minutes="60">' + escapeHtml(T.noteIn1h) + '</button>'
            +           '<button type="button" class="notifier-notes-quick" data-tomorrow="1">' + escapeHtml(T.noteTomorrow) + '</button>'
            +           '<button type="submit" class="notifier-btn notifier-btn-primary notifier-notes-save">'
            +             escapeHtml(T.noteAdd)
            +           '</button>'
            +         '</div>'
            +       '</form>'
            +       '<ul class="notifier-notes-list" role="list"></ul>'
            +       '<div class="notifier-notes-empty" hidden>'
            +         '<div class="notifier-bell-empty-art" aria-hidden="true"><i class="fas fa-list-check"></i></div>'
            +         '<div class="notifier-bell-empty-title">' + escapeHtml(T.noteEmpty) + '</div>'
            +         '<div class="notifier-bell-empty-hint">' + escapeHtml(T.noteEmptyHint) + '</div>'
            +       '</div>'
            +     '</div>'
            +     '<ul class="notifier-bell-list" role="list"></ul>'
            +     '<div class="notifier-bell-empty" hidden>'
            +       '<div class="notifier-bell-empty-art" aria-hidden="true"><i class="fas fa-bell-slash"></i></div>'
            +       '<div class="notifier-bell-empty-title"></div>'
            +       '<div class="notifier-bell-empty-hint"></div>'
            +     '</div>'
            +     '<button type="button" class="notifier-bell-loadmore" hidden>' + escapeHtml(T.loadMore) + '</button>'
            +   '</div>'
            +   '<div class="notifier-status" role="status" hidden></div>'
            +   '<div class="notifier-bell-panel-footer">'
            +     '<button type="button" class="notifier-bell-markall"></button>'
            +     '<button type="button" class="notifier-bell-settings" title="' + escapeHtml(T.settings) + '">'
            +       '<i class="fas fa-cog" aria-hidden="true"></i> ' + escapeHtml(T.settings)
            +     '</button>'
            +   '</div>'
            + '</div>';
        return el;
    }

    function setCollapsed(bell, collapsed) {
        try { localStorage.setItem(LS_COLLAPSED_KEY, collapsed ? '1' : '0'); } catch (e) { /* ignore */ }
        if (!bell) return;

        bell.classList.toggle('is-collapsed', !!collapsed);
        var btn = bell.querySelector('.notifier-bell-btn');
        if (btn) btn.setAttribute('aria-hidden', collapsed ? 'true' : 'false');

        if (collapsed) {
            closePanel(bell);
        }
    }

    function installBell() {
        if (wrap()) return;
        // Fixed bottom-right: GLPI header DOM varies too much by theme for
        // a selector-based mount to be reliable.
        var bell = buildBell();
        bell.classList.add('notifier-bell-floating');
        document.body.appendChild(bell);
        wireEvents(bell);
        wireDrag(bell);

        var stored = loadPosition();
        if (stored) applyPosition(bell, stored);
        window.addEventListener('resize', function() {
            if (state.position) applyPosition(bell, state.position);
        });
    }

    // ------------------------------------------------------------------ position

    function loadPosition() {
        try {
            var pos = JSON.parse(localStorage.getItem(LS_POS_KEY) || 'null');
            return pos && typeof pos.x === 'number' && typeof pos.y === 'number' ? pos : null;
        } catch (e) { return null; }
    }

    function savePosition(pos) {
        try { localStorage.setItem(LS_POS_KEY, JSON.stringify(pos)); } catch (e) { /* ignore */ }
    }

    // Evenly spaced slots between the two edges, roughly GRID_STEP apart.
    function gridAxis(size, extent) {
        var min   = BELL_MARGIN + size / 2;
        var max   = extent - BELL_MARGIN - size / 2;
        var steps = Math.max(1, Math.round((max - min) / GRID_STEP));
        return { min: min, step: (max - min) / steps, steps: steps };
    }

    function nearestSlot(value, axis) {
        var i = Math.round((value - axis.min) / axis.step);
        return axis.min + Math.min(axis.steps, Math.max(0, i)) * axis.step;
    }

    // Stored as viewport fractions so it survives a resize.
    function applyPosition(bell, pos) {
        var btn = bell.querySelector('.notifier-bell-btn');
        if (!btn) return;
        var vw = window.innerWidth, vh = window.innerHeight;
        var w  = btn.offsetWidth || 56,  h = btn.offsetHeight || 56;
        var ax = gridAxis(w, vw), ay = gridAxis(h, vh);
        var cx = nearestSlot(pos.x * vw, ax);
        var cy = nearestSlot(pos.y * vh, ay);
        state.position = { x: cx / vw, y: cy / vh };

        var grid = document.querySelector('.notifier-grid-overlay');
        if (grid) {
            grid.style.backgroundSize = ax.step + 'px ' + ay.step + 'px';
            grid.style.backgroundPosition = (ax.min - ax.step / 2) + 'px ' + (ay.min - ay.step / 2) + 'px';
        }

        var left   = Math.round(cx - w / 2);
        var top    = Math.round(cy - h / 2);
        var isTop  = cy < vh / 2;
        var isLeft = cx < vw / 2;
        var room   = isTop ? vh - (top + h) - 32 : top - 32;

        // Keep the panel on screen when the bell sits away from an edge.
        var panelW = vw <= 600 ? Math.min(460, vw - 28) : 440;
        var spill  = isLeft
            ? Math.max(0, left + panelW - (vw - BELL_MARGIN))
            : Math.max(0, BELL_MARGIN - (left + w - panelW));

        bell.style.setProperty('--notifier-x', left + 'px');
        bell.style.setProperty('--notifier-y', top + 'px');
        bell.style.setProperty('--notifier-panel-max', Math.max(0, room) + 'px');
        bell.style.setProperty('--notifier-panel-dx', -spill + 'px');
        bell.classList.add('has-position');
        bell.classList.toggle('is-top', isTop);
        bell.classList.toggle('is-left', isLeft);
    }

    function wireDrag(bell) {
        var btn   = bell.querySelector('.notifier-bell-btn');
        var start = null;

        btn.addEventListener('pointerdown', function(e) {
            if (e.button !== 0 || bell.classList.contains('is-collapsed')) return;
            start = { id: e.pointerId, x: e.clientX, y: e.clientY, dragging: false };
            try { btn.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
        });

        btn.addEventListener('pointermove', function(e) {
            if (!start) return;
            if (!start.dragging) {
                if (Math.abs(e.clientX - start.x) < DRAG_THRESHOLD && Math.abs(e.clientY - start.y) < DRAG_THRESHOLD) return;
                start.dragging = true;
                var rect = btn.getBoundingClientRect();
                start.ox = e.clientX - (rect.left + rect.width / 2);
                start.oy = e.clientY - (rect.top + rect.height / 2);
                bell.classList.add('is-dragging');
                closePanel(bell);
                var grid = document.createElement('div');
                grid.className = 'notifier-grid-overlay';
                document.body.appendChild(grid);
            }
            applyPosition(bell, {
                x: (e.clientX - start.ox) / window.innerWidth,
                y: (e.clientY - start.oy) / window.innerHeight
            });
        });

        function end() {
            if (!start) return;
            var dragged = start.dragging;
            start = null;
            bell.classList.remove('is-dragging');
            var grid = document.querySelector('.notifier-grid-overlay');
            if (grid) grid.remove();
            if (!dragged) return;
            savePosition(state.position);
            // The click that follows pointerup would toggle the panel.
            swallowNextClick = true;
            setTimeout(function() { swallowNextClick = false; }, 300);
        }
        btn.addEventListener('pointerup', end);
        btn.addEventListener('pointercancel', end);
    }

    // ------------------------------------------------------------------ render

    function visibleItems() {
        if (state.tab === 'unread') {
            return state.items.filter(function(i) { return !i.is_read; });
        }
        return state.items;
    }

    function groupKey(item) {
        return item.itemtype + ':' + item.items_id;
    }

    function groupItems(items) {
        var byKey = Object.create(null);
        var order = [];
        items.forEach(function(item) {
            var key = groupKey(item);
            if (!byKey[key]) {
                byKey[key] = {
                    key:      key,
                    itemtype: item.itemtype,
                    items_id: item.items_id,
                    title:    item.title,
                    url:      item.url,
                    events:   []
                };
                order.push(key);
            }
            byKey[key].events.push(item);
        });
        return order.map(function(k) { return byKey[k]; });
    }

    function eventsForKey(key) {
        var sep = key.indexOf(':');
        if (sep < 0) return [];
        var itemtype = key.substring(0, sep);
        var itemsId  = parseInt(key.substring(sep + 1), 10);
        return state.items.filter(function(ev) {
            return ev.itemtype === itemtype && ev.items_id === itemsId;
        });
    }

    function actorSummary(events) {
        var names = [];
        events.forEach(function(ev) {
            if (ev.actor_name && names.indexOf(ev.actor_name) === -1) names.push(ev.actor_name);
        });
        if (!names.length) return '';
        if (names.length === 1) return names[0];
        return t('andOthers', { name: names[0], n: names.length - 1 });
    }

    function render() {
        var bell = wrap();
        if (!bell) return;

        // An overdue task needs attention just as much as an unread bell,
        // so both feed the same badge. Counted locally so a reminder
        // maturing does not have to wait for the next poll to show up.
        state.notesDue = dueNoteCount();
        var displayCount = state.unreadGroups + state.notesDue;

        var badge = bell.querySelector('.notifier-bell-badge');
        if (displayCount > 0) {
            badge.textContent = displayCount > 99 ? '99+' : String(displayCount);
            badge.hidden = false;
            bell.classList.add('has-unread');
        } else {
            badge.hidden = true;
            bell.classList.remove('has-unread');
        }

        var countEl = bell.querySelector('.notifier-bell-panel-count');
        if (countEl) countEl.textContent = displayCount > 99 ? '99+' : String(displayCount);

        var offlineEl = bell.querySelector('.notifier-bell-offline');
        if (offlineEl) offlineEl.hidden = !state.offline;

        bell.querySelectorAll('.notifier-bell-tab').forEach(function(btn) {
            var isActive = btn.dataset.tab === state.tab;
            btn.classList.toggle('is-active', isActive);
            btn.setAttribute('aria-selected', String(isActive));
        });

        // Only overdue tasks get a number. A pending one is a list entry,
        // not an alert, and a badge on it reads as "act on this now".
        bell.querySelector('.notifier-unread-count').textContent = state.unreadGroups || '';
        var tabCount = bell.querySelector('.notifier-bell-tab-count');
        if (tabCount) {
            tabCount.textContent = String(state.notesDue);
            tabCount.hidden = state.notesDue === 0;
        }

        var clearBtn = bell.querySelector('.notifier-bell-search-clear');
        if (clearBtn) clearBtn.hidden = !bell.querySelector('.notifier-bell-search-input').value;

        var notesPane = bell.querySelector('.notifier-notes');
        var isNotes   = state.tab === 'notes';

        // The search box and "mark all" only mean anything for the feed.
        var searchBox = bell.querySelector('.notifier-tools');
        var markAll   = bell.querySelector('.notifier-bell-markall');
        if (searchBox) searchBox.hidden = isNotes;
        markAll.hidden = isNotes || !state.unreadGroups || !state.total
            || (state.loaded >= state.total && !state.items.some(function(item) { return !item.is_read; }));
        markAll.textContent = state.search || state.type ? T.matching : T.markAllRead;
        if (notesPane) notesPane.hidden = !isNotes;

        var list  = bell.querySelector('.notifier-bell-list');
        var empty = bell.querySelector('.notifier-bell-empty');

        if (isNotes) {
            closeSnoozeMenu();
            list.hidden  = true;
            empty.hidden = true;
            var loadMoreEl = bell.querySelector('.notifier-bell-loadmore');
            if (loadMoreEl) loadMoreEl.hidden = true;
            renderNotes(bell);
            syncDocumentTitle();
            return;
        }

        list.hidden = false;
        var items = visibleItems();
        if (!items.length) {
            list.replaceChildren();
            empty.hidden = false;
            empty.querySelector('.notifier-bell-empty-art').hidden = state.loading;
            empty.querySelector('.notifier-bell-empty-title').textContent =
                state.loading ? T.loading : state.type ? T.filterEmpty : state.search ? T.noResults : T.noNotifications;
            empty.querySelector('.notifier-bell-empty-hint').textContent =
                state.loading ? '' : state.type ? T.filterHint : state.search ? T.noResultsHint : T.noNotificationsHint;
        } else {
            empty.hidden = true;
            renderGroups(list, groupItems(items));
        }

        var loadMore = bell.querySelector('.notifier-bell-loadmore');
        if (loadMore) {
            loadMore.hidden = state.loaded >= state.total || state.loaded > 5000;
            loadMore.disabled = state.loading;
            loadMore.textContent = state.loading ? T.loading : T.loadMore;
        }

        syncDocumentTitle();
    }

    function renderGroups(list, groups) {
        var today = new Date();
        today.setHours(0, 0, 0, 0);
        var yesterday = new Date(today);
        yesterday.setDate(today.getDate() - 1);
        var previous = '';
        var rows = new Map();
        var index = 0;
        var active = document.activeElement;
        var focused = list.contains(active) && active.closest('.notifier-bell-group');
        var scroll = list.scrollTop;

        Array.from(list.children).forEach(function(row) { rows.set(row.dataset.key, row); });

        function place(row) {
            var next = list.children[index++];
            if (next !== row) list.insertBefore(row, next || null);
        }

        groups.forEach(function(group) {
            var time = group.events[0].created_ts * 1000;
            var day = time >= today ? 'today' : time >= yesterday ? 'yesterday' : 'earlier';
            if (day !== previous) {
                var heading = rows.get(day) || document.createElement('li');
                heading.className = 'notifier-day';
                heading.dataset.key = day;
                heading.textContent = T[day];
                place(heading);
                previous = day;
            }

            var row = rows.get(group.key);
            var signature = JSON.stringify([group.events, state.expanded.has(group.key), hasOpenNoteFor(group)]);
            if (!row || row.signature !== signature) {
                var next = buildGroupNode(group);
                var qa = row && row.querySelector('.notifier-qa');
                if (qa && next.querySelector('.notifier-qa')) next.querySelector('.notifier-qa').replaceWith(qa);
                next.signature = signature;
                row = next;
            }
            row.querySelector('.notifier-time').textContent = timeAgo(group.events[0].created_ts);
            row.querySelectorAll('.notifier-bell-sub-item .notifier-bell-item-meta').forEach(function(meta, i) {
                meta.textContent = timeAgo(group.events[i].created_ts);
            });
            place(row);
        });
        while (list.children.length > index) list.lastChild.remove();
        if (focused && document.activeElement !== active) {
            var current = Array.from(list.children).find(function(row) { return row.dataset.key === focused.dataset.key; });
            var target = active.isConnected ? active : current && current.querySelector('.' + active.classList[0]);
            if (target) target.focus({ preventScroll: true });
        }
        list.scrollTop = scroll;
    }

    // ------------------------------------------------------------------ notes

    function dueNoteCount() {
        var now = Date.now() / 1000;
        return state.notes.filter(function(n) {
            return !n.is_done && n.remind_ts && n.remind_ts <= now;
        }).length;
    }

    function renderNotes(bell) {
        var list  = bell.querySelector('.notifier-notes-list');
        var empty = bell.querySelector('.notifier-notes-empty');
        if (!list) return;

        var signature = JSON.stringify([state.notes, Math.floor(Date.now() / 60000)]);
        if (list.signature === signature) return;
        list.signature = signature;
        list.innerHTML = '';

        if (!state.notes.length) {
            empty.hidden = false;
            return;
        }
        empty.hidden = true;

        state.notes.forEach(function(note) {
            list.appendChild(buildNoteNode(note));
        });
    }

    function buildNoteNode(note) {
        var overdue = !note.is_done && note.remind_ts && note.remind_ts * 1000 <= Date.now();

        var li = document.createElement('li');
        li.className = 'notifier-note'
            + (note.is_done ? ' is-done' : '')
            + (overdue ? ' is-overdue' : '');
        li.dataset.id = note.id;

        var when = '';
        if (note.remind_ts) {
            when = '<span class="notifier-note-when">'
                + '<i class="fas fa-clock" aria-hidden="true"></i> '
                + escapeHtml(formatWhen(note.remind_ts))
                + '</span>';
        }

        var link = '';
        if (note.url && note.itemtype && note.items_id) {
            link = '<a class="notifier-note-link" href="' + escapeHtml(note.url) + '">'
                + escapeHtml(note.itemtype + ' #' + note.items_id) + '</a>';
        }

        var toggleLabel = note.is_done ? T.noteUndo : T.noteDone;

        li.innerHTML = ''
            + '<button type="button" class="notifier-note-check" data-note="toggle"'
            +   ' role="checkbox" aria-checked="' + (note.is_done ? 'true' : 'false') + '"'
            +   ' title="' + escapeHtml(toggleLabel) + '" aria-label="' + escapeHtml(toggleLabel) + '">'
            +   '<i class="fas fa-check" aria-hidden="true"></i>'
            + '</button>'
            + '<div class="notifier-note-body">'
            +   '<span class="notifier-note-text">' + escapeHtml(note.content) + '</span>'
            +   (when || link ? '<span class="notifier-note-meta">' + when + link + '</span>' : '')
            + '</div>'
            + '<button type="button" class="notifier-note-delete" data-note="delete"'
            +   ' title="' + escapeHtml(T.noteDelete) + '" aria-label="' + escapeHtml(T.noteDelete) + '">'
            +   '<i class="fas fa-trash-can" aria-hidden="true"></i>'
            + '</button>';

        return li;
    }

    function formatWhen(epochSeconds) {
        var due   = new Date(epochSeconds * 1000);
        var now   = new Date();
        var time  = due.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        var sameDay = due.toDateString() === now.toDateString();

        return sameDay ? time : due.toLocaleDateString([], { day: 'numeric', month: 'short' }) + ' ' + time;
    }

    /**
     * Fires once per due reminder while a page is open, and catches up on
     * anything that came due while the user was away.
     */
    function announceDueNotes() {
        var now = Date.now() / 1000;

        state.notes.forEach(function(note) {
            if (note.is_done || note.notified || !note.remind_ts) return;
            if (note.remind_ts > now) return;

            note.notified = true;
            call('notes.php', { action: 'seen', id: note.id }).catch(function() {});

            if (desktopAllowed()) {
                try {
                    var popup = new window.Notification(T.noteReminder, { body: note.content, tag: 'notifier-note-' + note.id });
                    popup.onclick = function() {
                        window.focus();
                        if (note.url && isSameOrigin(note.url)) window.location.href = note.url;
                        else {
                            state.tab = 'notes';
                            openPanel(wrap());
                            render();
                        }
                        popup.close();
                    };
                } catch (e) { /* the in-page list still shows it */ }
            }
            playChime();
        });
    }

    function addNote(bell) {
        var input = bell.querySelector('.notifier-notes-input');
        var when  = bell.querySelector('.notifier-notes-when');
        var text  = input ? input.value.trim() : '';

        if (!text) {
            if (input) input.focus();
            return;
        }

        var params = { action: 'add', content: text };
        if (when && when.value) {
            var ts = Math.floor(new Date(when.value).getTime() / 1000);
            if (ts > 0) params.remind_ts = ts;
        }

        call('notes.php', params).then(function(resp) {
            if (resp && resp.notes) {
                state.notes    = resp.notes;
                state.notesDue = resp.due || 0;
            }
            notify(T.remindAdded);
            if (input) input.value = '';
            if (when)  when.value = '';
            render();
            if (input) input.focus();
        }).catch(function(err) {
            notify(T.actionFailed);
        });
    }

    function setNoteWhen(bell, date) {
        var when = bell.querySelector('.notifier-notes-when');
        if (!when) return;
        when.value = localTime(date);
    }

    function localTime(date) {
        var pad = function(n) { return String(n).padStart(2, '0'); };
        return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate())
            + 'T' + pad(date.getHours()) + ':' + pad(date.getMinutes());
    }

    function buildGroupNode(group) {
        var unreadEvents = group.events.filter(function(e) { return !e.is_read; });
        var groupUnread  = unreadEvents.length > 0;
        var primary      = group.events[0];
        var batched      = group.events.length > 1;
        var isExpanded   = state.expanded.has(group.key);

        var li = document.createElement('li');
        li.className = 'notifier-bell-group notifier-event-' + escapeHtml(primary.event)
            + (groupUnread ? ' is-unread' : ' is-read')
            + (batched     ? ' is-batched' : '')
            + (isExpanded  ? ' is-expanded' : '');
        li.dataset.key = group.key;
        li.dataset.url = group.url;

        var header = document.createElement('div');
        header.className = 'notifier-bell-item notifier-bell-group-header'
            + (groupUnread ? ' is-unread' : ' is-read');

        var summary = actorSummary(group.events);
        var meta    = '<span class="notifier-time"></span>';
        if (batched) {
            meta += ' <span class="notifier-bell-group-meta-count">· '
                + escapeHtml(t('groupedUpdates', { n: group.events.length })) + '</span>';
        }

        // Buttons sit outside the activatable region: a role="button"
        // must not contain other controls.
        header.innerHTML = ''
            + '<div class="notifier-bell-group-main" role="button" tabindex="0"'
            +   ' aria-label="' + escapeHtml(group.title + ' — ' + primary.message) + '">'
            +   avatarHtml(primary)
            +   '<div class="notifier-bell-item-body">'
            +     '<div class="notifier-bell-item-title">' + escapeHtml(group.title) + '</div>'
            +     '<div class="notifier-bell-item-msg">'
            +       (summary ? '<strong>' + escapeHtml(summary) + '</strong> ' : '')
            +       escapeHtml(primary.message)
            +     '</div>'
            +     '<div class="notifier-bell-item-meta">' + meta + '</div>'
            +   '</div>'
            + '</div>'
            + '<div class="notifier-bell-item-actions">'
            +   (batched || (CFG.quick_actions_enabled && CFG.statuses[group.itemtype]) ? expandButtonHtml(isExpanded) : '')
            +   '<button type="button" class="notifier-more" aria-expanded="false" aria-label="' + escapeHtml(T.more) + '">•••</button>'
            +   '<span class="notifier-secondary">'
            +   remindButtonHtml(group)
            +   (CFG.snooze_enabled && groupUnread ? snoozeButtonHtml() : '')
            +   '</span>'
            +   toggleButtonHtml(groupUnread ? 'group-read' : 'group-unread', groupUnread)
            + '</div>';
        li.appendChild(header);

        if (isExpanded) {
            var drawer = document.createElement('div');
            drawer.className = 'notifier-bell-drawer';

            if (CFG.quick_actions_enabled && CFG.statuses[group.itemtype]) {
                drawer.appendChild(buildQuickActions(group));
            }

            if (batched) {
                var ul = document.createElement('ul');
                ul.className = 'notifier-bell-subs';
                group.events.forEach(function(ev) { ul.appendChild(buildSubNode(ev)); });
                drawer.appendChild(ul);
            }

            li.appendChild(drawer);
        }

        return li;
    }

    /** Initials plus an event badge: you see who acted before reading. */
    function avatarHtml(item) {
        var initials = initialsOf(item.actor_name);
        var icon     = '<span class="notifier-avatar-badge notifier-event-badge-' + escapeHtml(item.event) + '">'
            + '<i class="fas ' + eventIcon(item.event) + '" aria-hidden="true"></i></span>';

        if (!initials) {
            return '<div class="notifier-avatar is-system" aria-hidden="true">'
                + '<i class="fas ' + eventIcon(item.event) + '"></i>' + icon + '</div>';
        }

        // Photo on top of the initials: if it 404s the initials show through.
        var img = item.actor_avatar
            ? '<img class="notifier-avatar-img" src="' + escapeHtml(item.actor_avatar)
                + '" alt="" loading="lazy" onerror="this.remove()">'
            : '';

        return '<div class="notifier-avatar" aria-hidden="true" style="--notifier-avatar-hue:'
            + hueOf(item.actor_name) + '">'
            + '<span class="notifier-avatar-initials">' + escapeHtml(initials) + '</span>'
            + img + icon + '</div>';
    }

    function toggleButtonHtml(action, isUnread) {
        var label = isUnread ? T.markAsRead : T.markAsUnread;
        return '<button type="button" class="notifier-bell-item-toggle"'
            + ' data-action="' + escapeHtml(action) + '"'
            + ' title="' + escapeHtml(label) + '" aria-label="' + escapeHtml(label) + '">'
            + '<i class="fas ' + (isUnread ? 'fa-check' : 'fa-rotate-left') + '" aria-hidden="true"></i>'
            + '</button>';
    }

    function expandButtonHtml(isExpanded) {
        var label = isExpanded ? T.collapseGroup : T.expandGroup;
        return '<button type="button" class="notifier-bell-group-expand" data-action="expand"'
            + ' aria-expanded="' + (isExpanded ? 'true' : 'false') + '"'
            + ' title="' + escapeHtml(label) + '" aria-label="' + escapeHtml(label) + '">'
            + '<i class="fas fa-chevron-down" aria-hidden="true"></i></button>';
    }

    function snoozeButtonHtml() {
        return '<button type="button" class="notifier-bell-snooze" data-action="snooze"'
            + ' title="' + escapeHtml(T.snooze) + '" aria-label="' + escapeHtml(T.snooze) + '"'
            + ' aria-haspopup="dialog">'
            + '<i class="fas fa-clock" aria-hidden="true"></i></button>';
    }

    function hasOpenNoteFor(group) {
        return state.notes.some(function(n) {
            return !n.is_done && n.itemtype === group.itemtype && n.items_id === group.items_id;
        });
    }

    function remindButtonHtml(group) {
        var linked = hasOpenNoteFor(group);
        var label  = linked ? T.remindExisting : T.remind;
        return '<button type="button" class="notifier-bell-remind' + (linked ? ' is-linked' : '') + '"'
            + ' data-action="remind"'
            + ' title="' + escapeHtml(label) + '" aria-label="' + escapeHtml(label) + '"'
            + ' aria-haspopup="menu">'
            + '<i class="fas fa-bookmark" aria-hidden="true"></i></button>';
    }

    function buildQuickActions(group) {
        var box = document.createElement('div');
        box.className = 'notifier-qa';

        var statuses = CFG.statuses[group.itemtype] || [];
        var options  = statuses.map(function(s) {
            return '<option value="' + escapeHtml(s.id) + '">' + escapeHtml(s.label) + '</option>';
        }).join('');

        box.innerHTML = ''
            + '<div class="notifier-qa-label">' + escapeHtml(T.quickActions) + '</div>'
            + '<div class="notifier-qa-row">'
            +   '<button type="button" class="notifier-qa-btn" data-qa="take">'
            +     '<i class="fas fa-user-check" aria-hidden="true"></i> ' + escapeHtml(T.actionTake)
            +   '</button>'
            +   '<label class="notifier-qa-status">'
            +     '<span class="notifier-visually-hidden">' + escapeHtml(T.actionStatus) + '</span>'
            +     '<select class="notifier-qa-select" data-qa="status">'
            +       '<option value="">' + escapeHtml(T.actionStatus) + '</option>'
            +       options
            +     '</select>'
            +   '</label>'
            + '</div>'
            + '<div class="notifier-qa-row">'
            +   '<input type="text" class="notifier-qa-input" maxlength="500"'
            +     ' placeholder="' + escapeHtml(T.followupPlaceholder) + '"'
            +     ' aria-label="' + escapeHtml(T.actionFollowup) + '">'
            +   '<button type="button" class="notifier-qa-btn notifier-qa-send" data-qa="followup">'
            +     '<i class="fas fa-paper-plane" aria-hidden="true"></i> ' + escapeHtml(T.send)
            +   '</button>'
            + '</div>'
            + '<div class="notifier-qa-feedback" hidden></div>';

        var input = box.querySelector('.notifier-qa-input');
        input.value = state.drafts.get(group.key) || '';
        input.addEventListener('input', function() {
            if (input.value) state.drafts.set(group.key, input.value);
            else state.drafts.delete(group.key);
        });
        return box;
    }

    function buildSubNode(item) {
        var li = document.createElement('li');
        li.className = 'notifier-bell-sub-item notifier-event-' + escapeHtml(item.event)
            + (item.is_read ? ' is-read' : ' is-unread');
        li.dataset.id  = item.id;
        li.dataset.url = item.url;

        var label = item.is_read ? T.markAsUnread : T.markAsRead;

        li.innerHTML = ''
            + '<div class="notifier-bell-sub-icon notifier-event-badge-' + escapeHtml(item.event) + '">'
            +   '<i class="fas ' + eventIcon(item.event) + '" aria-hidden="true"></i>'
            + '</div>'
            + '<div class="notifier-bell-sub-body">'
            +   '<div class="notifier-bell-sub-msg">'
            +     (item.actor_name ? '<strong>' + escapeHtml(item.actor_name) + '</strong> ' : '')
            +     escapeHtml(item.message)
            +   '</div>'
            +   '<div class="notifier-bell-item-meta">' + escapeHtml(timeAgo(item.created_ts)) + '</div>'
            + '</div>'
            + '<button type="button" class="notifier-bell-item-toggle"'
            +   ' data-action="' + (item.is_read ? 'unread' : 'read') + '"'
            +   ' title="' + escapeHtml(label) + '" aria-label="' + escapeHtml(label) + '">'
            +   '<i class="fas ' + (item.is_read ? 'fa-rotate-left' : 'fa-check') + '" aria-hidden="true"></i>'
            + '</button>';
        return li;
    }

    function eventIcon(event) {
        switch (event) {
            case 'assigned':       return 'fa-user-check';
            case 'commented':      return 'fa-comment-dots';
            case 'status_changed': return 'fa-arrows-rotate';
            case 'solution':       return 'fa-lightbulb';
            case 'task_added':     return 'fa-list-check';
            case 'created':        return 'fa-plus';
            case 'updated':        return 'fa-pen';
            case 'validation':     return 'fa-stamp';
            case 'mention':        return 'fa-at';
            case 'deadline':       return 'fa-hourglass-half';
            default:               return 'fa-bell';
        }
    }

    // ------------------------------------------------------------------ mutations

    function markRead(id)   { return call('markread.php', { id: id }); }
    function markUnread(id) { return call('markunread.php', { id: id }); }

    var statusTimer;

    function notify(message, ids) {
        var status = wrap().querySelector('.notifier-status');
        clearTimeout(statusTimer);
        status.textContent = message;
        status.hidden = false;
        status.classList.toggle('is-error', message === T.actionFailed);
        if (ids && ids.length) {
            var undo = document.createElement('button');
            undo.type = 'button';
            undo.textContent = T.undo;
            undo.onclick = function() {
                undo.disabled = true;
                var requests = [];
                for (var i = 0; i < ids.length; i += 80) {
                    requests.push(call('markunread.php', { ids: ids.slice(i, i + 80).join(',') }));
                }
                finishAction(Promise.all(requests), T.actionDone);
            };
            status.appendChild(undo);
        }
        statusTimer = setTimeout(function() { status.hidden = true; }, ids && ids.length ? 8000 : 3000);
    }

    function finishAction(request, message, ids, row) {
        return request.then(function(result) {
            notify(message, ids || result.changed);
            if (row && row.animate && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
                return row.animate([{ opacity: 1 }, { opacity: 0, transform: 'translateX(10px)' }], 150).finished;
            }
        }).catch(function() {
            notify(T.actionFailed);
        }).then(function() {
            feedEtag = null;
            return reload();
        });
    }

    function snoozeGroup(group, minutes) {
        return call('snooze.php', {
            itemtype: group.itemtype,
            items_id: group.items_id,
            minutes:  minutes
        });
    }

    function minutesUntilTomorrowMorning() {
        var now  = new Date();
        var then = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 0, 0, 0);
        return Math.max(1, Math.round((then - now) / 60000));
    }

    // ------------------------------------------------------------------ snooze menu

    function placeMenu(anchor, menu) {
        var panel = anchor.closest('.notifier-bell-panel');
        var y = anchor.getBoundingClientRect().bottom - panel.getBoundingClientRect().top + 4;
        var more = anchor.closest('.notifier-bell-item-actions').querySelector('.notifier-more');
        more.setAttribute('aria-expanded', 'false');
        panel.appendChild(menu);
        menu.style.top = Math.max(6, Math.min(y, panel.clientHeight - menu.offsetHeight - 8)) + 'px';
        anchor.setAttribute('aria-expanded', 'true');
        menu.querySelector('button').focus();
    }

    function openSnoozeMenu(anchor, group) {
        closeSnoozeMenu();

        var menu = document.createElement('div');
        menu.className = 'notifier-snooze-menu';
        menu.innerHTML = [
            { minutes: 60,  label: T.snooze1h },
            { minutes: 180, label: T.snooze3h },
            { minutes: minutesUntilTomorrowMorning(), label: T.snoozeTomorrow }
        ].map(function(option) {
            return '<button type="button" data-minutes="' + option.minutes + '">'
                + escapeHtml(option.label) + '</button>';
        }).join('');

        menu.setAttribute('role', 'dialog');
        menu.setAttribute('aria-label', T.snooze);
        var form = document.createElement('form');
        form.innerHTML = '<label>' + escapeHtml(T.customTime) + '<input type="datetime-local" required></label>'
            + '<button type="submit">' + escapeHtml(T.snooze) + '</button>';
        var input = form.querySelector('input');
        input.min = localTime(new Date(Date.now() + 60000));
        input.max = localTime(new Date(Date.now() + 604800000));
        form.onsubmit = function(e) {
            e.preventDefault();
            var minutes = Math.ceil((new Date(input.value).getTime() - Date.now()) / 60000);
            if (!(minutes >= 1 && minutes <= 10080)) {
                input.min = localTime(new Date(Date.now() + 60000));
                input.reportValidity();
                return;
            }
            snooze(minutes);
        };
        menu.appendChild(form);
        placeMenu(anchor, menu);

        function snooze(minutes) {
            closeSnoozeMenu();
            finishAction(snoozeGroup(group, minutes), T.snoozed, null, anchor.closest('.notifier-bell-group'));
        }

        menu.addEventListener('click', function(e) {
            var btn = e.target.closest('[data-minutes]');
            if (!btn) return;
            e.preventDefault();
            e.stopPropagation();
            snooze(parseInt(btn.dataset.minutes, 10));
        });
    }

    function closeSnoozeMenu() {
        var open = document.querySelector('.notifier-snooze-menu');
        if (open) open.remove();
        document.querySelectorAll('.notifier-bell-snooze[aria-expanded="true"], .notifier-bell-remind[aria-expanded="true"]')
            .forEach(function(btn) { btn.setAttribute('aria-expanded', 'false'); });
    }

    // ------------------------------------------------------------------ reminder from a notification

    function openRemindMenu(anchor, group) {
        closeSnoozeMenu();

        var tomorrow = Math.floor(Date.now() / 1000) + minutesUntilTomorrowMorning() * 60;
        var menu = document.createElement('div');
        menu.className = 'notifier-snooze-menu';
        menu.setAttribute('role', 'menu');
        menu.innerHTML = [
            { ts: Math.floor(Date.now() / 1000) + 3600, label: T.noteIn1h },
            { ts: tomorrow,                             label: T.noteTomorrow },
            { ts: 0,                                    label: T.remindNoTime }
        ].map(function(option) {
            return '<button type="button" role="menuitem" data-remind="' + option.ts + '">'
                + escapeHtml(option.label) + '</button>';
        }).join('');

        placeMenu(anchor, menu);

        menu.addEventListener('click', function(e) {
            var btn = e.target.closest('[data-remind]');
            if (!btn) return;
            e.preventDefault();
            e.stopPropagation();
            closeSnoozeMenu();
            createReminder(group, parseInt(btn.dataset.remind, 10));
        });
    }

    function createReminder(group, remindTs) {
        var params = {
            action:   'add',
            content:  group.title || (group.itemtype + ' #' + group.items_id),
            itemtype: group.itemtype,
            items_id: group.items_id
        };
        if (remindTs > 0) params.remind_ts = remindTs;

        return call('notes.php', params).then(function(resp) {
            if (resp && resp.notes) {
                state.notes    = resp.notes;
                state.notesDue = resp.due || 0;
            }
            render();
            notify(T.remindAdded);
            flashRemindButton(group.key, true);
        }).catch(function(err) {
            notify(T.actionFailed);
            flashRemindButton(group.key, false);
        });
    }

    function flashRemindButton(key, ok) {
        var bell = wrap();
        if (!bell) return;
        var li = bell.querySelector('.notifier-bell-group[data-key="' + key.replace(/"/g, '') + '"]');
        var btn = li ? li.querySelector('.notifier-bell-remind') : null;
        if (!btn) return;

        var icon = btn.querySelector('i');
        btn.classList.add(ok ? 'is-flash' : 'is-failed');
        btn.title = ok ? T.remindAdded : T.actionFailed;
        if (icon) icon.className = 'fas ' + (ok ? 'fa-check' : 'fa-triangle-exclamation');

        setTimeout(function() {
            if (!btn.isConnected) return;
            btn.classList.remove('is-flash', 'is-failed');
            btn.title = btn.getAttribute('aria-label');
            if (icon) icon.className = 'fas fa-bookmark';
        }, 2600);
    }

    // ------------------------------------------------------------------ quick actions

    function runQuickAction(box, group, action, extra) {
        var feedback = box.querySelector('.notifier-qa-feedback');
        var params   = {
            action:   action,
            itemtype: group.itemtype,
            items_id: group.items_id
        };
        Object.keys(extra || {}).forEach(function(k) { params[k] = extra[k]; });

        box.classList.add('is-busy');

        return request('action.php', params).then(function(response) {
            if (response.status === 403) {
                // Stale token or real denial; retry once before blaming the user.
                return refreshToken()
                    .then(function() { return request('action.php', params); })
                    .then(function(retry) {
                        if (retry.status === 403) throw new Error('forbidden');
                        if (!retry.ok) throw new Error('failed');
                        return retry.json();
                    });
            }
            if (!response.ok) throw new Error('failed');
            return response.json();
        }).then(function() {
            if (action === 'followup' && (state.drafts.get(group.key) || '').trim() === extra.content) {
                state.drafts.delete(group.key);
                box.querySelector('.notifier-qa-input').value = '';
            }
            notify(T.actionDone);
            reload();
        }).catch(function(err) {
            var message = String(err && err.message) === 'forbidden' ? T.actionForbidden : T.actionFailed;
            showFeedback(feedback, message, false);
        }).then(function() {
            box.classList.remove('is-busy');
        });
    }

    function showFeedback(el, message, ok) {
        if (!el) return;
        el.textContent = message;
        el.classList.toggle('is-error', !ok);
        el.hidden = false;
        setTimeout(function() { el.hidden = true; }, 2600);
    }

    // ------------------------------------------------------------------ preferences modal

    function buildPreferencesModal() {
        var overlay = document.createElement('div');
        overlay.className = 'notifier-modal-overlay';
        overlay.setAttribute('role', 'dialog');
        overlay.setAttribute('aria-modal', 'true');
        overlay.setAttribute('aria-label', T.preferencesTitle);
        overlay.hidden = true;

        var withEntity = !!CFG.entity_watch_enabled;
        function cell(key, label) {
            return key ? '<td data-label="' + escapeHtml(label) + '">' + switchHtml(key, label) + '</td>' : '<td></td>';
        }

        var typeRows = PREF_TYPES.map(function(p) {
            return ''
                + '<tr>'
                +   '<th scope="row">' + escapeHtml(T[p.typeLabelKey] || p.slug) + '</th>'
                +   cell(p.direct, T.colDirect)
                +   cell(p.group, T.colGroup)
                +   (withEntity ? cell(p.entity, T.colEntity) : '')
                + '</tr>';
        }).join('');

        var eventRows = EVENTS.map(function(ev) {
            return ''
                + '<li class="notifier-pref-event">'
                +   '<span class="notifier-pref-event-icon notifier-event-badge-' + escapeHtml(ev.slug) + '">'
                +     '<i class="fas ' + eventIcon(ev.slug) + '" aria-hidden="true"></i>'
                +   '</span>'
                +   '<span class="notifier-pref-event-label">' + escapeHtml(ev.label) + '</span>'
                +   switchHtml('notify_event_' + ev.slug, ev.label)
                + '</li>';
        }).join('');

        overlay.innerHTML = ''
            + '<div class="notifier-modal">'
            +   '<div class="notifier-modal-header">'
            +     '<h3 class="notifier-modal-title"><i class="fas fa-cog" aria-hidden="true"></i> ' + escapeHtml(T.preferencesTitle) + '</h3>'
            +     '<button type="button" class="notifier-modal-close" aria-label="' + escapeHtml(T.close) + '" title="' + escapeHtml(T.close) + '">'
            +       '<i class="fas fa-times" aria-hidden="true"></i>'
            +     '</button>'
            +   '</div>'
            +   '<div class="notifier-modal-body">'
            +     '<label class="notifier-density">' + escapeHtml(T.density)
            +       '<select><option value="comfortable">' + escapeHtml(T.comfortable) + '</option>'
            +       '<option value="compact">' + escapeHtml(T.compact) + '</option></select>'
            +     '</label><p class="notifier-pref-sub">' + escapeHtml(T.densityHint) + '</p>'
            +     '<div class="notifier-pref-event">'
            +       '<span class="notifier-pref-event-label">' + escapeHtml(T.readOnOpen)
            +         '<small>' + escapeHtml(T.readOnOpenHint) + '</small></span>'
            +       switchHtml('read_on_open', T.readOnOpen)
            +     '</div>'
            +     '<p class="notifier-modal-intro">' + escapeHtml(T.preferencesIntro) + '</p>'

            +     '<h4 class="notifier-pref-heading">' + escapeHtml(T.sectionTypes) + '</h4>'
            +     '<table class="notifier-pref-table">'
            +       '<thead><tr><th></th>'
            +         '<th>' + escapeHtml(T.colDirect) + '</th>'
            +         '<th>' + escapeHtml(T.colGroup) + '</th>'
            +         (withEntity ? '<th>' + escapeHtml(T.colEntity) + '</th>' : '')
            +       '</tr></thead>'
            +       '<tbody>' + typeRows + '</tbody>'
            +     '</table>'
            +     (withEntity ? '<p class="notifier-pref-sub">' + escapeHtml(T.entityHint) + '</p>' : '')

            +     '<h4 class="notifier-pref-heading">' + escapeHtml(T.sectionEvents) + '</h4>'
            +     '<p class="notifier-pref-sub">' + escapeHtml(T.eventsIntro) + '</p>'
            +     '<ul class="notifier-pref-events">' + eventRows + '</ul>'

            +     '<h4 class="notifier-pref-heading">' + escapeHtml(T.sectionDelivery) + '</h4>'
            +     '<ul class="notifier-pref-events">'
            +       '<li class="notifier-pref-event">'
            +         '<span class="notifier-pref-event-icon"><i class="fas fa-desktop" aria-hidden="true"></i></span>'
            +         '<span class="notifier-pref-event-label">' + escapeHtml(T.desktopEnabled)
            +           '<small>' + escapeHtml(T.desktopHint) + '</small></span>'
            +         switchHtml('desktop_enabled', T.desktopEnabled)
            +       '</li>'
            +       '<li class="notifier-pref-event">'
            +         '<span class="notifier-pref-event-icon"><i class="fas fa-volume-high" aria-hidden="true"></i></span>'
            +         '<span class="notifier-pref-event-label">' + escapeHtml(T.soundEnabled)
            +           '<small>' + escapeHtml(T.soundHint) + '</small></span>'
            +         switchHtml('sound_enabled', T.soundEnabled)
            +       '</li>'
            +     '</ul>'
            +     '<div class="notifier-modal-warning" hidden></div>'
            +     '<div class="notifier-modal-toast" hidden><i class="fas fa-check-circle" aria-hidden="true"></i> ' + escapeHtml(T.saved) + '</div>'
            +   '</div>'
            +   '<div class="notifier-modal-footer">'
            +     '<button type="button" class="notifier-btn notifier-btn-secondary" data-action="cancel">' + escapeHtml(T.cancel) + '</button>'
            +     '<button type="button" class="notifier-btn notifier-btn-primary" data-action="save">' + escapeHtml(T.save) + '</button>'
            +   '</div>'
            + '</div>';

        return overlay;
    }

    function switchHtml(prefKey, label) {
        return '<label class="notifier-switch" title="' + escapeHtml(label) + '">'
            + '<input type="checkbox" data-pref="' + escapeHtml(prefKey) + '"'
            + ' aria-label="' + escapeHtml(label) + '" checked>'
            + '<span class="notifier-switch-slider"></span></label>';
    }

    function ensurePreferencesModal() {
        var existing = document.querySelector('.notifier-modal-overlay');
        if (existing) return existing;
        var overlay = buildPreferencesModal();
        document.body.appendChild(overlay);
        wirePreferencesModal(overlay);
        return overlay;
    }

    function wirePreferencesModal(overlay) {
        var modal = overlay.querySelector('.notifier-modal');

        overlay.addEventListener('click', function(e) {
            if (e.target === overlay) closePreferences(overlay);
        });
        modal.addEventListener('click', function(e) { e.stopPropagation(); });

        overlay.querySelector('.notifier-modal-close')
            .addEventListener('click', function() { closePreferences(overlay); });
        overlay.querySelector('[data-action="cancel"]')
            .addEventListener('click', function() { closePreferences(overlay); });
        overlay.querySelector('[data-action="save"]')
            .addEventListener('click', function() { savePreferences(overlay); });

        // Permission needs a user gesture, so it happens on the toggle.
        var desktopToggle = overlay.querySelector('input[data-pref="desktop_enabled"]');
        if (desktopToggle) {
            desktopToggle.addEventListener('change', function() {
                if (!desktopToggle.checked) return;
                requestDesktopPermission(overlay, desktopToggle);
            });
        }

        overlay.addEventListener('keydown', function(e) {
            if (e.key === 'Escape') {
                e.stopPropagation();
                closePreferences(overlay);
                return;
            }
            if (e.key === 'Tab') trapFocus(e, modal);
        });
    }

    function requestDesktopPermission(overlay, toggle) {
        var warning = overlay.querySelector('.notifier-modal-warning');

        if (!('Notification' in window)) {
            toggle.checked = false;
            showWarning(warning, T.permissionDenied);
            return;
        }
        if (window.Notification.permission === 'granted') return;
        if (window.Notification.permission === 'denied') {
            toggle.checked = false;
            showWarning(warning, T.permissionDenied);
            return;
        }

        window.Notification.requestPermission().then(function(result) {
            if (result !== 'granted') {
                toggle.checked = false;
                showWarning(warning, T.permissionDenied);
            }
        });
    }

    function showWarning(el, message) {
        if (!el) return;
        el.textContent = message;
        el.hidden = false;
    }

    function trapFocus(e, container) {
        var focusable = container.querySelectorAll(
            'button:not([disabled]), input:not([disabled]), select, textarea, [href], [tabindex]:not([tabindex="-1"])'
        );
        if (!focusable.length) return;

        var first = focusable[0];
        var last  = focusable[focusable.length - 1];

        if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus();
        }
    }

    function openPreferences() {
        var overlay = ensurePreferencesModal();
        overlay.hidden = false;

        overlay.querySelector('.notifier-density select').value = wrap().classList.contains('is-compact') ? 'compact' : 'comfortable';
        applyPrefsToModal(overlay, state.prefs);

        var edited = false;
        overlay.onchange = function() { edited = true; };
        call('preferences.php').then(function(resp) {
            if (edited || overlay.hidden) return;
            var prefs = (resp && resp.preferences) || {};
            state.prefs = prefs;
            applyPrefsToModal(overlay, prefs);
        }).catch(function() { /* keep whatever we already had */ });

        overlay.querySelector('.notifier-density select').focus();
    }

    function applyPrefsToModal(overlay, prefs) {
        overlay.querySelectorAll('input[data-pref]').forEach(function(input) {
            var key = input.dataset.pref;
            input.checked = prefs[key] === undefined ? true : !!Number(prefs[key]);
        });
    }

    function closePreferences(overlay) {
        overlay.hidden = true;
        var toast = overlay.querySelector('.notifier-modal-toast');
        if (toast) toast.hidden = true;
        var warning = overlay.querySelector('.notifier-modal-warning');
        if (warning) warning.hidden = true;

        var settings = document.querySelector('.notifier-bell-settings');
        if (settings) settings.focus();
    }

    function savePreferences(overlay) {
        var params = { save: '1' };
        overlay.querySelectorAll('input[data-pref]').forEach(function(input) {
            params[input.dataset.pref] = input.checked ? '1' : '0';
        });

        var saveBtn = overlay.querySelector('[data-action="save"]');
        saveBtn.disabled = true;

        call('preferences.php', params).then(function(resp) {
            if (resp && resp.preferences) state.prefs = resp.preferences;

            var density = overlay.querySelector('.notifier-density select').value;
            wrap().classList.toggle('is-compact', density === 'compact');
            try { localStorage.setItem('notifier:density', density); } catch (e) {}
            feedEtag = null;
            var toast = overlay.querySelector('.notifier-modal-toast');
            if (toast) {
                toast.hidden = false;
                setTimeout(function() { toast.hidden = true; }, 1800);
            }
            setTimeout(function() { closePreferences(overlay); }, 900);

            reload();
        }).catch(function(err) {
            showWarning(overlay.querySelector('.notifier-modal-warning'), T.actionFailed);
        }).then(function() {
            saveBtn.disabled = false;
        });
    }

    // ------------------------------------------------------------------ panel

    function openPanel(bell) {
        var panel = bell.querySelector('.notifier-bell-panel');
        var btn   = bell.querySelector('.notifier-bell-btn');
        panel.hidden = false;
        btn.setAttribute('aria-expanded', 'true');
        idleFactor = 1;
        reload();
        schedulePoll();
    }

    function closePanel(bell) {
        var panel = bell.querySelector('.notifier-bell-panel');
        var btn   = bell.querySelector('.notifier-bell-btn');
        if (panel) panel.hidden = true;
        if (btn) btn.setAttribute('aria-expanded', 'false');
        closeSnoozeMenu();
    }

    function isPanelOpen(bell) {
        var panel = bell.querySelector('.notifier-bell-panel');
        return panel && !panel.hidden;
    }

    function moveFocus(list, direction) {
        var rows = Array.prototype.slice.call(list.querySelectorAll('.notifier-bell-group-main'));
        if (!rows.length) return;
        var index = rows.indexOf(document.activeElement);
        var next  = index === -1
            ? (direction > 0 ? 0 : rows.length - 1)
            : Math.min(rows.length - 1, Math.max(0, index + direction));
        rows[next].focus();
    }

    // ------------------------------------------------------------------ events

    function wireEvents(bell) {
        var btn      = bell.querySelector('.notifier-bell-btn');
        var panel    = bell.querySelector('.notifier-bell-panel');
        var list     = bell.querySelector('.notifier-bell-list');
        var markAll  = bell.querySelector('.notifier-bell-markall');
        var minimize = bell.querySelector('.notifier-bell-minimize');
        var restore  = bell.querySelector('.notifier-bell-restore');
        var settings = bell.querySelector('.notifier-bell-settings');
        var loadMore = bell.querySelector('.notifier-bell-loadmore');
        var search   = bell.querySelector('.notifier-bell-search-input');
        var clear    = bell.querySelector('.notifier-bell-search-clear');

        btn.addEventListener('click', function(e) {
            e.stopPropagation();
            if (swallowNextClick) {
                swallowNextClick = false;
                return;
            }
            if (bell.classList.contains('is-collapsed')) {
                setCollapsed(bell, false);
                openPanel(bell);
                return;
            }
            if (isPanelOpen(bell)) closePanel(bell);
            else openPanel(bell);
        });

        if (restore) {
            restore.addEventListener('click', function(e) {
                e.stopPropagation();
                setCollapsed(bell, false);
                openPanel(bell);
            });
        }

        if (minimize) {
            minimize.addEventListener('click', function(e) {
                e.preventDefault();
                e.stopPropagation();
                setCollapsed(bell, true);
                btn.focus();
            });
        }

        var narrow = window.matchMedia('(max-width: 420px)');
        function updatePlaceholder() {
            search.placeholder = narrow.matches ? T.search : T.searchPlaceholder;
        }
        updatePlaceholder();
        narrow.addEventListener('change', updatePlaceholder);

        var filter = bell.querySelector('.notifier-filter');
        filter.addEventListener('change', function() {
            state.type = filter.value;
            resetFeed();
        });

        function resetFeed() {
            closeSnoozeMenu();
            state.items = [];
            state.total = state.loaded = 0;
            list.scrollTop = 0;
            feedEtag = null;
            reload();
            render();
        }

        bell.querySelectorAll('.notifier-bell-tab').forEach(function(tab) {
            tab.addEventListener('click', function(e) {
                e.preventDefault();
                e.stopPropagation();
                if (state.tab === tab.dataset.tab) return;
                state.tab = tab.dataset.tab;
                saveTab(state.tab);
                if (state.tab === 'notes') render();
                else resetFeed();
            });
        });

        if (settings) {
            settings.addEventListener('click', function(e) {
                e.preventDefault();
                e.stopPropagation();
                openPreferences();
            });
        }

        if (markAll) {
            markAll.addEventListener('click', function(e) {
                e.preventDefault();
                e.stopPropagation();
                if (markAll.disabled || search.value.trim() !== state.search) return;
                markAll.disabled = true;
                finishAction(call('markallread.php', { q: state.search, type: state.type }), T.marked)
                    .then(function() { markAll.disabled = false; });
            });
        }

        if (loadMore) {
            loadMore.addEventListener('click', function(e) {
                e.preventDefault();
                e.stopPropagation();
                loadNextPage();
            });
        }

        if (search) {
            var debounce = null;
            search.addEventListener('input', function() {
                markAll.hidden = true;
                clear.hidden = !search.value;
                clearTimeout(debounce);
                debounce = setTimeout(function() {
                    state.search = search.value.trim();
                    resetFeed();
                }, SEARCH_DEBOUNCE);
            });
            search.addEventListener('keydown', function(e) {
                if (e.key === 'Escape' && search.value) {
                    e.stopPropagation();
                    search.value = '';
                    clearTimeout(debounce);
                    state.search = '';
                    resetFeed();
                }
            });
        }

        if (clear) {
            clear.addEventListener('click', function(e) {
                e.preventDefault();
                e.stopPropagation();
                if (search) search.value = '';
                clearTimeout(debounce);
                state.search = '';
                resetFeed();
                if (search) search.focus();
            });
        }

        document.addEventListener('click', function(e) {
            if (!isPanelOpen(bell)) return;
            if (bell.contains(e.target)) return;
            var overlay = document.querySelector('.notifier-modal-overlay');
            if (overlay && !overlay.hidden && overlay.contains(e.target)) return;
            closePanel(bell);
        });

        panel.addEventListener('keydown', function(e) {
            if (e.key === 'Escape') {
                if (bell.querySelector('.notifier-snooze-menu')) {
                    var anchor = bell.querySelector('.notifier-secondary [aria-expanded="true"]');
                    closeSnoozeMenu();
                    if (anchor) {
                        var more = anchor.closest('.notifier-bell-item-actions').querySelector('.notifier-more');
                        (more.offsetWidth ? more : anchor).focus();
                    }
                    return;
                }
                closePanel(bell);
                btn.focus();
                return;
            }
            if (e.target.closest('input, select, textarea, .notifier-snooze-menu')) return;
            if (e.target.matches('.notifier-bell-tab') && ['ArrowLeft', 'ArrowRight'].includes(e.key)) {
                e.preventDefault();
                var tabs = Array.from(bell.querySelectorAll('.notifier-bell-tab'));
                var step = e.key === 'ArrowRight' ? 1 : -1;
                var tab = tabs[(tabs.indexOf(e.target) + step + tabs.length) % tabs.length];
                tab.focus();
                tab.click();
                return;
            }
            if (state.tab === 'notes') return;
            if (e.key === 'ArrowDown') { e.preventDefault(); moveFocus(list, 1); }
            if (e.key === 'ArrowUp')   { e.preventDefault(); moveFocus(list, -1); }
        });

        list.addEventListener('keydown', function(e) {
            if (e.key !== 'Enter' && e.key !== ' ') return;
            var main = e.target.closest('.notifier-bell-group-main');
            if (!main) return;
            e.preventDefault();
            main.click();
        });

        list.addEventListener('click', onListClick);

        var notesForm = bell.querySelector('.notifier-notes-add');
        if (notesForm) {
            notesForm.addEventListener('submit', function(e) {
                e.preventDefault();
                e.stopPropagation();
                addNote(bell);
            });

            notesForm.addEventListener('click', function(e) {
                var quick = e.target.closest('.notifier-notes-quick');
                if (!quick) return;
                e.preventDefault();
                e.stopPropagation();

                var when = new Date();
                if (quick.dataset.tomorrow) {
                    when.setDate(when.getDate() + 1);
                    when.setHours(9, 0, 0, 0);
                } else {
                    when.setMinutes(when.getMinutes() + parseInt(quick.dataset.minutes, 10));
                }
                setNoteWhen(bell, when);
            });
        }

        var notesList = bell.querySelector('.notifier-notes-list');
        if (notesList) {
            notesList.addEventListener('click', function(e) {
                var btn = e.target.closest('[data-note]');
                if (!btn) return;

                var li = btn.closest('.notifier-note');
                var id = li ? parseInt(li.dataset.id, 10) : 0;
                if (!id) return;

                e.preventDefault();
                e.stopPropagation();

                var note   = state.notes.filter(function(n) { return n.id === id; })[0];
                var params = btn.dataset.note === 'delete'
                    ? { action: 'delete', id: id }
                    : { action: 'toggle', id: id, done: (note && note.is_done) ? 0 : 1 };

                call('notes.php', params).then(function(resp) {
                    if (resp && resp.notes) {
                        state.notes    = resp.notes;
                        state.notesDue = resp.due || 0;
                    }
                    render();
                    notify(T.actionDone);
                }).catch(function(err) {
                    notify(T.actionFailed);
                });
            });
        }

        // Keeps relative timestamps honest, and fires a reminder on the
        // minute it is due rather than waiting for the next poll.
        setInterval(function() {
            announceDueNotes();
            if (isPanelOpen(bell)) render();
        }, 15000);
    }

    function onListClick(e) {
        var subLi = e.target.closest('.notifier-bell-sub-item');
        if (subLi) {
            e.stopPropagation();
            var subId = parseInt(subLi.dataset.id, 10);
            if (!subId) return;

            var subToggle = e.target.closest('.notifier-bell-item-toggle');
            if (subToggle) {
                e.preventDefault();
                var op = subToggle.dataset.action === 'unread' ? markUnread : markRead;
                var read = op === markRead;
                finishAction(op(subId), read ? T.marked : T.actionDone, read ? [subId] : null,
                    read && state.tab === 'unread' ? subLi : null);
                return;
            }

            navigateTo(subLi.dataset.url, [subId]);
            return;
        }

        var groupLi = e.target.closest('.notifier-bell-group');
        if (!groupLi) return;
        var key = groupLi.dataset.key;
        if (!key) return;

        var known = eventsForKey(key);
        var group = {
            key:      key,
            itemtype: key.substring(0, key.indexOf(':')),
            items_id: parseInt(key.substring(key.indexOf(':') + 1), 10),
            title:    known.length ? known[0].title : ''
        };

        var more = e.target.closest('.notifier-more');
        if (more) {
            var opened = more.getAttribute('aria-expanded') === 'true';
            closeSnoozeMenu();
            document.querySelectorAll('.notifier-more[aria-expanded="true"]').forEach(function(btn) {
                btn.setAttribute('aria-expanded', 'false');
            });
            more.setAttribute('aria-expanded', String(!opened));
            if (!opened) more.nextElementSibling.scrollIntoView({ block: 'nearest' });
            return;
        }

        var qaBox = e.target.closest('.notifier-qa');
        if (qaBox) {
            e.stopPropagation();
            handleQuickAction(e, qaBox, group);
            return;
        }

        var expandBtn = e.target.closest('.notifier-bell-group-expand');
        if (expandBtn) {
            e.preventDefault();
            e.stopPropagation();
            var drawer = groupLi.querySelector('.notifier-bell-drawer');
            if (drawer && drawer.animate && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
                expandBtn.disabled = true;
                drawer.animate([{ opacity: 1 }, { opacity: 0 }], 120).onfinish = function() {
                    state.expanded.delete(key);
                    render();
                };
            } else {
                if (state.expanded.has(key)) state.expanded.delete(key);
                else state.expanded.add(key);
                render();
            }
            return;
        }

        var remindBtn = e.target.closest('.notifier-bell-remind');
        if (remindBtn) {
            e.preventDefault();
            e.stopPropagation();
            if (remindBtn.getAttribute('aria-expanded') === 'true') closeSnoozeMenu();
            else openRemindMenu(remindBtn, group);
            return;
        }

        var snoozeBtn = e.target.closest('.notifier-bell-snooze');
        if (snoozeBtn) {
            e.preventDefault();
            e.stopPropagation();
            if (document.querySelector('.notifier-snooze-menu')) closeSnoozeMenu();
            else openSnoozeMenu(snoozeBtn, group);
            return;
        }

        var toggleBtn = e.target.closest('.notifier-bell-item-toggle');
        if (toggleBtn) {
            e.preventDefault();
            e.stopPropagation();
            var events = eventsForKey(key);
            if (!events.length) return;

            var wantRead = toggleBtn.dataset.action === 'group-read';
            var changed = events
                .filter(function(ev) { return wantRead ? !ev.is_read : ev.is_read; })
                .map(function(ev) { return ev.id; });
            finishAction(Promise.all(changed.map(wantRead ? markRead : markUnread)),
                wantRead ? T.marked : T.actionDone, wantRead ? changed : null,
                wantRead && state.tab === 'unread' ? groupLi : null);
            return;
        }

        var unreadIds = known.filter(function(ev) { return !ev.is_read; })
            .map(function(ev) { return ev.id; });
        navigateTo(groupLi.dataset.url, unreadIds);
    }

    function navigateTo(url, ids) {
        if (!url || !isSameOrigin(url)) return;
        var pending = Number(state.prefs.read_on_open) === 0 ? [] : ids.map(function(id) {
            return call('markread.php', { id: id, on_open: 1 });
        });
        Promise.allSettled(pending).then(function() { window.location.href = url; });
    }

    function handleQuickAction(e, box, group) {
        var select = e.target.closest('.notifier-qa-select');
        if (select) return; // handled by its own change listener

        var btn = e.target.closest('[data-qa]');
        if (!btn) return;

        if (btn.dataset.qa === 'take') {
            runQuickAction(box, group, 'take');
            return;
        }

        if (btn.dataset.qa === 'followup') {
            var input = box.querySelector('.notifier-qa-input');
            var text  = input ? input.value.trim() : '';
            if (!text) {
                if (input) input.focus();
                return;
            }
            runQuickAction(box, group, 'followup', { content: text });
        }
    }

    // The select fires `change`, not `click`.
    document.addEventListener('change', function(e) {
        var select = e.target.closest ? e.target.closest('.notifier-qa-select') : null;
        if (!select || !select.value) return;

        var box     = select.closest('.notifier-qa');
        var groupLi = select.closest('.notifier-bell-group');
        if (!box || !groupLi) return;

        var key = groupLi.dataset.key;
        runQuickAction(box, {
            itemtype: key.substring(0, key.indexOf(':')),
            items_id: parseInt(key.substring(key.indexOf(':') + 1), 10)
        }, 'status', { status: select.value });

        select.value = '';
    });

    document.addEventListener('click', function(e) {
        if (!e.target.closest('.notifier-more, .notifier-secondary, .notifier-snooze-menu')) {
            document.querySelectorAll('.notifier-more[aria-expanded="true"]').forEach(function(btn) {
                btn.setAttribute('aria-expanded', 'false');
            });
        }
        if (
            !e.target.closest('.notifier-snooze-menu')
            && !e.target.closest('.notifier-bell-snooze')
            && !e.target.closest('.notifier-bell-remind')
        ) {
            closeSnoozeMenu();
        }
    });

    // ------------------------------------------------------------------ polling

    function feedParams() {
        return { q: state.search, type: state.type, unread: state.tab === 'unread' ? 1 : 0 };
    }

    function fetchFeed(offset, limit, replace) {
        var params = feedParams();
        var filter = JSON.stringify(params);
        var key = filter + '|' + limit;
        var headers = {};
        if (replace && feedEtag && feedKey === key) headers['If-None-Match'] = feedEtag;

        state.loading = true;
        if (!replace) render();

        return request('list.php', Object.assign(params, { limit: limit, offset: offset }), headers)
            .then(function(response) {
                if (filter !== JSON.stringify(feedParams())) return;
                if (response.status === 304) {
                    idleFactor = Math.min(idleFactor * 1.5, MAX_IDLE_FACTOR);
                    failedPolls = 0;
                    state.offline = false;
                    return;
                }
                return readJson(response).then(async function(data) {
                    var target = Math.min(state.loaded, data.total);
                    while (replace && data.items.length >= 100 && data.items.length < target) {
                        if (filter !== JSON.stringify(feedParams())) return;
                        var page = await request('list.php', Object.assign({}, params, {
                            offset: data.items.length, limit: Math.min(100, target - data.items.length)
                        })).then(readJson);
                        if (!page.items.length) break;
                        data.items = data.items.concat(page.items);
                    }
                    if (filter !== JSON.stringify(feedParams())) return;
                    failedPolls = 0;
                    state.offline = false;
                    idleFactor = 1;
                    if (replace) {
                        feedEtag = response.headers.get('ETag');
                        feedKey = key;
                    }
                    state.unread = data.unread || 0;
                    state.unreadGroups = data.unread_groups || 0;
                    state.total = data.total || 0;
                    if (data.notes) state.notes = data.notes;

                    var incoming = data.items || [];
                    state.items = replace ? incoming : state.items.concat(incoming);
                    state.loaded = state.items.length;
                    if (!incoming.length) state.total = state.loaded;
                    if (replace) announceArrivals(data.arrivals || incoming);
                    announceDueNotes();
                });
            }).catch(function() {
                failedPolls += 1;
                state.offline = failedPolls >= 2;
                idleFactor = Math.min(idleFactor * 2, MAX_IDLE_FACTOR);
                if (!replace || !state.loaded) notify(T.actionFailed);
            });
    }

    function reload(append) {
        if (pollInFlight) {
            reloadQueued = true;
            return Promise.resolve();
        }
        pollInFlight = true;
        var more = append === true;
        var limit = more ? CFG.list_limit : Math.min(Math.max(CFG.list_limit, state.loaded), 100);
        return fetchFeed(more ? state.loaded : 0, limit, !more).finally(function() {
            pollInFlight = false;
            state.loading = false;
            render();
            if (reloadQueued) {
                reloadQueued = false;
                return reload();
            }
        });
    }

    function loadNextPage() {
        if (state.loading || state.loaded >= state.total || state.loaded > 5000) return;
        reload(true);
    }

    function schedulePoll() {
        clearTimeout(pollTimer);

        // Resumes on visibilitychange.
        if (document.hidden) return;

        var delay = CFG.poll_interval * 1000 * idleFactor;
        pollTimer = setTimeout(function() {
            reload().then(schedulePoll);
        }, delay);
    }

    function startPolling() {
        reload().then(schedulePoll);

        document.addEventListener('visibilitychange', function() {
            if (document.hidden) {
                clearTimeout(pollTimer);
                return;
            }
            idleFactor = 1;
            reload().then(schedulePoll);
        });

        window.addEventListener('online', function() {
            idleFactor = 1;
            reload().then(schedulePoll);
        });
    }

    // ------------------------------------------------------------------ boot

    function applyBootstrap(data) {
        if (!data) return;

        if (data.token) TOKEN = data.token;
        if (data.i18n) {
            Object.keys(data.i18n).forEach(function(k) { T[k] = data.i18n[k]; });
        }
        if (data.config) {
            Object.keys(data.config).forEach(function(k) { CFG[k] = data.config[k]; });
        }
        if (data.preferences) state.prefs = data.preferences;
        if (data.events) EVENTS = data.events;
        applyBellColor(CFG.bell_color);
    }

    function applyBellColor(hex) {
        var m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
        if (!m) return;
        var rgb = [m[1], m[2], m[3]].map(function(h) { return parseInt(h, 16); }).join(', ');
        var style = document.createElement('style');
        style.textContent = '.notifier-bell-wrap.notifier-bell-wrap, .notifier-modal-overlay.notifier-modal-overlay, .notifier-grid-overlay.notifier-grid-overlay {'
            + '--notifier-primary: ' + hex + '; --notifier-primary-rgb: ' + rgb + '; }';
        document.head.appendChild(style);
    }

    function boot() {
        BASE_URL  = resolveBaseUrl();
        baseTitle = document.title;

        request('boot.php').then(readJson).then(applyBootstrap).catch(function() {
            // English fallbacks and default config; the bell still works.
        }).then(function() {
            installBell();
            var bell = wrap();
            if (bell && isStoredCollapsed()) setCollapsed(bell, true);
            startPolling();
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot);
    } else {
        boot();
    }
})();
