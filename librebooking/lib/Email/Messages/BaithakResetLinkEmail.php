<?php

require_once(ROOT_DIR . 'lib/Email/namespace.php');
require_once(ROOT_DIR . 'Domain/namespace.php');

/** Baithak: emails a one-time link to set a new password. */
class BaithakResetLinkEmail extends EmailMessage
{
    private User $user;
    private string $link;

    public function __construct(User $user, string $link)
    {
        parent::__construct($user->Language());
        $this->user = $user;
        $this->link = $link;
    }

    public function To(): EmailAddress
    {
        return new EmailAddress($this->user->EmailAddress(), $this->user->FullName());
    }

    public function Subject()
    {
        return $this->Translate('ResetPasswordRequest');
    }

    public function Body()
    {
        $this->Set('ResetLink', $this->link);
        $this->Set('Minutes', BaithakPasswordReset::LIFETIME_MINUTES);
        return $this->FetchTemplate('BaithakResetLink.tpl');
    }
}
