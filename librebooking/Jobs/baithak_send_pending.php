<?php

/**
 * Baithak: sends the WhatsApp and Slack messages of new bookings whose file upload did not finish.
 * Cron, every 5 minutes. Only alt-php 8.5 has the needed extensions on this host:
 * /opt/alt/php85/usr/bin/php -d memory_limit=512M -f /home/d5tufj19l3xq/booking.baithakrestaurant.in/Jobs/baithak_send_pending.php
 */

define('ROOT_DIR', __DIR__ . '/../');
require_once(ROOT_DIR . 'Domain/Access/namespace.php');
require_once(ROOT_DIR . 'lib/WebService/namespace.php');
require_once(ROOT_DIR . 'Jobs/JobCop.php');

JobCop::EnsureCommandLine();

try {
    $count = BaithakWhatsApp::SendPending();
    if ($count > 0) {
        Log::Debug('baithak_send_pending.php sent %s bookings', $count);
    }
} catch (Throwable $ex) {
    Log::Error('Error running baithak_send_pending.php: %s', $ex);
    echo 'Error: ' . $ex->getMessage() . "\n";
    exit(1);
}
