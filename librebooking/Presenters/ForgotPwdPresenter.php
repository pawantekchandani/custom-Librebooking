<?php

require_once(ROOT_DIR . 'lib/Config/namespace.php');
require_once(ROOT_DIR . 'lib/Common/namespace.php');
require_once(ROOT_DIR . 'Domain/Access/namespace.php');
require_once(ROOT_DIR . 'lib/Email/Messages/BaithakResetLinkEmail.php');
require_once(ROOT_DIR . 'lib/Baithak/BaithakPasswordReset.php');

class ForgotPwdPresenter
{
    /**
     * @var IForgotPwdPage
     */
    private $_page = null;

    public function __construct(IForgotPwdPage $page)
    {
        $this->_page = $page;
    }

    public function PageLoad()
    {
        if (
            Configuration::Instance()->GetKey(ConfigKeys::PASSWORD_DISABLE_RESET, new BooleanConverter())
            || !PluginManager::Instance()->LoadAuthentication()->ShowForgotPasswordPrompt()
        ) {
            $this->_page->SetEnabled(false);
            return;
        }

        if ($this->_page->ResetClicked()) {
            $this->SendRandomPassword();
            $this->_page->ShowResetEmailSent(true);
        }
    }

    public function SendRandomPassword()
    {
        $emailAddress = $this->_page->GetEmailAddress();

        Log::Debug('Password reset request for email address %s requested from REMOTE_ADDR: %s REMOTE_HOST: %s', $emailAddress, $_SERVER['REMOTE_ADDR'], $_SERVER['REMOTE_HOST']);

        // Baithak: email a one-time link. The password changes only when the user sets a new one with the link.
        $userRepository = new UserRepository();
        $user = $userRepository->FindByEmail($emailAddress);

        if ($user != null) {
            $token = BaithakPasswordReset::CreateToken((int)$user->Id());
            $link = rtrim(Configuration::Instance()->GetScriptUrl(), '/') . '/reset-password.php?t=' . $token;
            if (str_starts_with($link, '//')) {
                $link = 'https:' . $link;
            }
            ServiceLocator::GetEmailService()->Send(new BaithakResetLinkEmail($user, $link));
        }
    }
}
