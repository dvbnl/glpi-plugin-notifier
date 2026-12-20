<?php

// The feed for the session user. Answers 304 when nothing that could
// affect the response has changed — the common case when polling.

use GlpiPlugin\Notifier\Config as NotifierConfig;
use GlpiPlugin\Notifier\Endpoint;
use GlpiPlugin\Notifier\Note;
use GlpiPlugin\Notifier\Notification;

if (!defined('GLPI_ROOT')) {
    include(dirname(__DIR__, 3) . '/inc/includes.php');
}

Endpoint::begin();

$users_id = Endpoint::currentUser();

$limit  = Endpoint::intParam('limit', NotifierConfig::get('list_limit'));
$limit  = max(1, min(100, $limit));
$offset = max(0, min(5000, Endpoint::intParam('offset', 0)));
$search = Endpoint::stringParam('q');

$type = Endpoint::stringParam('type');
$unreadOnly = Endpoint::intParam('unread') === 1;

$signature = Notification::stateSignature($users_id);
$etag      = '"' . $signature . ':' . $limit . ':' . $offset . ':' . md5(serialize([$search, $type, $unreadOnly])) . '"';

// The client replays the ETag itself; no-store keeps the browser from
// serving a stale body behind our back.
if (trim((string)($_SERVER['HTTP_IF_NONE_MATCH'] ?? '')) === $etag) {
    header('ETag: ' . $etag);
    http_response_code(304);
    exit;
}

header('ETag: ' . $etag);

$items = Notification::getForUser($users_id, $limit, $offset, $search, $type, $unreadOnly);

Endpoint::json([
    'unread'        => Notification::countUnread($users_id),
    'unread_groups' => Notification::countUnreadGroups($users_id),
    'total'         => Notification::countVisible($users_id, $search, $type, $unreadOnly),
    'offset'        => $offset,
    'limit'         => $limit,
    'items'         => $items,
    // Keep alerts independent of the current search and filter.
    'arrivals'      => $offset === 0 && ($search !== '' || $type !== '')
        ? Notification::getForUser($users_id, 25, 0, '', '', true)
        : null,
    // Small and personal, so they ride along with the feed rather than
    // costing a second poll.
    'notes'         => Note::getForUser($users_id),
    'notes_due'     => Note::countDue($users_id),
]);
