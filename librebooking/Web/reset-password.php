<?php
// Baithak: page that the reset email links to. It sets a new password for a valid one-time link.

define('ROOT_DIR', '../');

require_once(ROOT_DIR . 'lib/ComposerDependenciesGuard.php');
EnsureComposerDependenciesInstalledForRequest();
require_once(ROOT_DIR . 'lib/Common/namespace.php');
require_once(ROOT_DIR . 'lib/Config/namespace.php');
require_once(ROOT_DIR . 'lib/Server/namespace.php');
require_once(ROOT_DIR . 'Domain/Access/namespace.php');
require_once(ROOT_DIR . 'lib/Application/Authentication/namespace.php');
require_once(ROOT_DIR . 'lib/Baithak/BaithakPasswordReset.php');

header('X-Frame-Options: DENY');
header('Referrer-Policy: no-referrer');
header('Cache-Control: no-store');

$token = (string)($_POST['t'] ?? $_GET['t'] ?? '');
$userId = BaithakPasswordReset::FindUserId($token);
$error = '';
$done = false;

if ($userId !== null && ($_SERVER['REQUEST_METHOD'] ?? '') === 'POST') {
    $password = (string)($_POST['password'] ?? '');
    $confirm = (string)($_POST['confirm'] ?? '');
    $complexity = new PasswordComplexityValidator($password);
    $complexity->Validate();
    if ($password !== $confirm) {
        $error = 'The two passwords do not match.';
    } elseif (!$complexity->IsValid()) {
        $error = implode(' ', $complexity->Messages());
    } else {
        $repo = new UserRepository();
        $user = $repo->LoadById($userId);
        $encrypted = (new PasswordEncryption())->EncryptPassword($password);
        $user->ChangePassword($encrypted->EncryptedPassword(), $encrypted->Salt());
        $repo->Update($user);
        BaithakPasswordReset::DeleteForUser($userId);
        $done = true;
    }
}

$e = fn(string $s): string => htmlspecialchars($s, ENT_QUOTES);
?>
<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Set a new password</title>
<style>
body{font-family:system-ui,sans-serif;background:#f5f2ec;margin:0;display:flex;justify-content:center;padding:48px 16px;color:#222}
form,.box{background:#fff;border-radius:12px;padding:28px;max-width:380px;width:100%;box-shadow:0 2px 12px rgba(0,0,0,.08)}
h1{font-size:24px;margin:0 0 16px}label{display:block;font-weight:600;margin:14px 0 6px}
input{width:100%;box-sizing:border-box;height:46px;border:1px solid #ccc;border-radius:8px;padding:0 12px;font-size:16px}
button{margin-top:20px;width:100%;height:50px;border:0;border-radius:8px;background:#7a1f1f;color:#fff;font-size:16px;font-weight:600}
.err{color:#b00020;margin-top:12px}a{color:#7a1f1f}
</style>
</head>
<body>
<?php if ($done): ?>
<div class="box"><h1>Password changed</h1><p>Your new password is set. Your old password no longer works.</p><p><a href="/">Log in</a></p></div>
<?php elseif ($userId === null): ?>
<div class="box"><h1>Link not valid</h1><p>This link has expired or was already used. Your password has not changed.</p><p><a href="/Web/forgot.php">Ask for a new link</a></p></div>
<?php else: ?>
<form method="post" action="reset-password.php">
<h1>Set a new password</h1>
<input type="hidden" name="t" value="<?= $e($token) ?>">
<label for="pw">New password</label><input id="pw" name="password" type="password" autocomplete="new-password" required>
<label for="pw2">New password again</label><input id="pw2" name="confirm" type="password" autocomplete="new-password" required>
<?php if ($error): ?><p class="err" role="alert"><?= $e($error) ?></p><?php endif; ?>
<button type="submit">Save new password</button>
</form>
<?php endif; ?>
</body>
</html>
