<?php

/**
 * Baithak: sends the WhatsApp and Slack messages of new bookings whose file upload did not finish,
 * sends the WhatsApp and Slack messages that failed again (up to 3 times),
 * copies new booking files to Google Drive, and writes the Google Sheet rows that did not go through.
 * Cron, every 5 minutes. Only alt-php 8.5 has the needed extensions on this host:
 * /opt/alt/php85/usr/bin/php -d memory_limit=512M -f /home/d5tufj19l3xq/booking.baithakrestaurant.in/Jobs/baithak_send_pending.php
 */

define('ROOT_DIR', __DIR__ . '/../');
require_once(ROOT_DIR . 'Domain/Access/namespace.php');
require_once(ROOT_DIR . 'lib/WebService/namespace.php');
require_once(ROOT_DIR . 'Jobs/JobCop.php');

JobCop::EnsureCommandLine();

$failed = false;
$tasks = [
    'booking messages' => fn() => BaithakWhatsApp::SendPending(),
    'queued messages' => fn() => BaithakWhatsApp::RetryFailed(),
    'bookings with files for Google Drive' => fn() => BaithakDrive::Sync(), // before the sheet, which shows the folder link
    'Google Sheet rows' => fn() => BaithakSheet::Sync(),
];
foreach ($tasks as $name => $run) {
    try {
        $count = $run();
        if ($count > 0) {
            Log::Debug('baithak_send_pending.php: %s %s', $count, $name);
        }
    } catch (Throwable $ex) {
        Log::Error('Error in baithak_send_pending.php, %s: %s', $name, $ex);
        echo "Error, $name: " . $ex->getMessage() . "\n";
        $failed = true;
    }
}
exit($failed ? 1 : 0);
