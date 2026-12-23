/**
 * Password gate for private case studies.
 * The files in data/casestudies/locked/<key>/ are encrypted by
 * scripts/encrypt-case-study.mjs; the password is the decryption key, so
 * nothing readable is served until it is right.
 */
(function () {
    'use strict';

    function fromBase64(text) {
        var binary = atob(text);
        var bytes = new Uint8Array(binary.length);
        for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return bytes;
    }

    function deriveKey(password, lock) {
        var raw = new TextEncoder().encode(password);
        return crypto.subtle.importKey('raw', raw, 'PBKDF2', false, ['deriveKey']).then(function (base) {
            return crypto.subtle.deriveKey(
                { name: 'PBKDF2', hash: 'SHA-256', salt: fromBase64(lock.salt), iterations: lock.iterations },
                base,
                { name: 'AES-GCM', length: 256 },
                false,
                ['decrypt']
            );
        });
    }

    function decrypt(key, bytes) {
        return crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) }, key, bytes.slice(12));
    }

    function unlock(password, lock) {
        return deriveKey(password, lock).then(function (key) {
            return decrypt(key, fromBase64(lock.content)).then(function (plain) {
                var content = JSON.parse(new TextDecoder().decode(plain));
                content.key = key;
                return content;
            });
        });
    }

    // Password is kept for this tab only, so a refresh doesn't ask again.
    function remembered(storageKey) {
        try { return sessionStorage.getItem(storageKey); } catch (e) { return null; }
    }

    function remember(storageKey, password) {
        try {
            if (password === null) sessionStorage.removeItem(storageKey);
            else sessionStorage.setItem(storageKey, password);
        } catch (e) { /* storage blocked: ask again next time */ }
    }

    /** Shows the gate, then calls onUnlock({ markdown, media, key }). */
    window.showCaseStudyLock = function (container, caseStudy, lock, gateHtml, onUnlock) {
        var storageKey = 'case-study-lock:' + caseStudy.key;

        function renderForm() {
            container.innerHTML = gateHtml(
                '<form class="cs-lock" id="case-study-lock">' +
                '<p class="cs-lock__intro">This case study is password protected. If I’ve shared it with you, the password came with the link.</p>' +
                '<label class="cs-lock__label" for="case-study-password">Password</label>' +
                '<div class="cs-lock__row">' +
                '<input class="cs-lock__input" id="case-study-password" type="password" autocomplete="current-password" autocapitalize="none" spellcheck="false" required aria-describedby="case-study-lock-error" />' +
                '<button class="page-status-retry cs-lock__button" type="submit">Unlock</button>' +
                '</div>' +
                '<p class="cs-lock__error" id="case-study-lock-error" role="alert"></p>' +
                '</form>'
            );

            var form = document.getElementById('case-study-lock');
            var input = document.getElementById('case-study-password');
            var button = form.querySelector('button');
            var error = document.getElementById('case-study-lock-error');

            if (!window.crypto || !crypto.subtle) {
                error.textContent = 'This page needs a secure (https) connection to unlock.';
                button.disabled = true;
                return;
            }

            form.addEventListener('submit', function (e) {
                e.preventDefault();
                if (button.disabled) return;
                var password = input.value.trim();
                error.textContent = '';
                input.removeAttribute('aria-invalid');
                button.disabled = true;
                button.textContent = 'Unlocking…';
                unlock(password, lock).then(function (content) {
                    remember(storageKey, password);
                    onUnlock(content);
                    var title = container.querySelector('h1');
                    if (title) {
                        title.setAttribute('tabindex', '-1');
                        title.focus({ preventScroll: true });
                    }
                }, function () {
                    button.disabled = false;
                    button.textContent = 'Unlock';
                    error.textContent = 'That password didn’t work. Check it and try again.';
                    input.setAttribute('aria-invalid', 'true');
                    input.select();
                });
            });
        }

        var saved = remembered(storageKey);
        if (!saved || !window.crypto || !crypto.subtle) {
            renderForm();
            return;
        }
        unlock(saved, lock).then(onUnlock, function () {
            remember(storageKey, null);
            renderForm();
        });
    };

    /**
     * Swaps private media paths for placeholders before the HTML reaches the page.
     * Media that wasn't supplied is removed along with its figure.
     */
    window.prepareLockedHtml = function (html, content) {
        var template = document.createElement('template');
        template.innerHTML = html;
        var nodes = template.content.querySelectorAll('img[src^="./"], video[src^="./"]');
        for (var i = 0; i < nodes.length; i++) {
            var node = nodes[i];
            var ref = node.getAttribute('src');
            node.removeAttribute('src');
            var link = node.closest('a');
            if (link) link.removeAttribute('href');
            if (content.media[ref]) {
                node.setAttribute('data-locked-src', ref);
            } else {
                var gone = node.closest('figure') || link || node;
                var parent = gone.parentNode;
                if (!parent) continue;
                parent.removeChild(gone);
                if (parent.nodeName === 'P' && !parent.textContent.trim() && !parent.children.length) parent.remove();
            }
        }
        return template.innerHTML;
    };

    /** Fetches, decrypts and attaches each media file. */
    window.loadLockedMedia = function (container, caseStudy, content) {
        var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        var nodes = container.querySelectorAll('[data-locked-src]');
        Array.prototype.forEach.call(nodes, function (node) {
            var item = content.media[node.getAttribute('data-locked-src')];
            fetch('data/casestudies/locked/' + caseStudy.key + '/' + item.file)
                .then(function (response) {
                    if (!response.ok) throw new Error('Request failed: ' + response.status);
                    return response.arrayBuffer();
                })
                .then(function (buffer) { return decrypt(content.key, new Uint8Array(buffer)); })
                .then(function (plain) {
                    node.src = URL.createObjectURL(new Blob([plain], { type: item.type }));
                    node.removeAttribute('data-locked-src');
                    if (node.nodeName !== 'VIDEO') return;
                    if (reduced) {
                        node.controls = true;
                        return;
                    }
                    // The scroll observer may have fired before the video had a source.
                    var rect = node.getBoundingClientRect();
                    if (rect.bottom > 0 && rect.top < window.innerHeight) node.play().catch(function () {});
                })
                .catch(function (err) { console.error('Locked media failed:', item.file, err); });
        });
    };
})();
