import { settingsStringKey } from "@/i18n/settings-string-keys";

import * as React from 'react'
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Callout } from '@/components/ui/callout'
import { Label } from '@/components/ui/label'
import { Input } from '@/components/ui/input'
import {
    InputOTP,
    InputOTPGroup,
    InputOTPSlot,
} from '@/components/ui/input-otp'
import {
    enrollMFAAction,
    verifyMFAEnrollmentAction,
} from '@/features/settings/account/actions'
import { toast } from 'sonner'
import OAuthButtons from '@/components/(gateway)/auth/OAuthButtons'
import { isPublicLocale } from '@/i18n/routing'
import { useLocale, useTranslations } from '@/i18n/react'
import { localizedSettingsError } from '@/i18n/error-messages'
import { Loader2, QrCode, Key, CheckCircle2, Copy } from 'lucide-react'
import Image from '@/components/image'
import { writeClipboardText } from '@/lib/clipboard'

type EnrollmentStep = 'authenticate' | 'qr-code' | 'verify' | 'success'

interface MFAEnrollmentFlowProps {
    hasPassword: boolean
    open: boolean
    onOpenChange: (open: boolean) => void
    onSuccess?: () => void
}

export function MFAEnrollmentFlow({
    hasPassword,
    open,
    onOpenChange,
    onSuccess,
}: MFAEnrollmentFlowProps) {
    const locale = useLocale()
    const [reauthProvider, setReauthProvider] = React.useState<string>()
    const t = useTranslations('SettingsUI')
    const s = (key: string) => t(settingsStringKey(key) as never)
    const [step, setStep] = React.useState<EnrollmentStep>('authenticate')
    const [loading, setLoading] = React.useState(false)
    const [qrCode, setQrCode] = React.useState<string | null>(null)
    const [secret, setSecret] = React.useState<string | null>(null)
    const [factorId, setFactorId] = React.useState<string | null>(null)
    const [verificationCode, setVerificationCode] = React.useState('')
    const [secretCopied, setSecretCopied] = React.useState(false)
    const [currentPassword, setCurrentPassword] = React.useState('')

    // Reset state when dialog closes
    React.useEffect(() => {
		if (open) return
		const timeout = window.setTimeout(() => {
			setStep('authenticate')
			setQrCode(null)
			setSecret(null)
			setFactorId(null)
			setVerificationCode('')
			setSecretCopied(false)
			setCurrentPassword('')
            setReauthProvider(undefined)
		}, 300)
		return () => window.clearTimeout(timeout)
    }, [open])

    const startEnrollment = React.useCallback(async () => {
        setLoading(true)
        try {
            const result = await enrollMFAAction({ data: hasPassword ? currentPassword : undefined })
            if ('reauthProvider' in result) {
                setReauthProvider(result.reauthProvider)
                return
            }
            setQrCode(result.qrCode)
            setSecret(result.secret)
            setFactorId(result.factorId)
			setStep('qr-code')
        } catch (error: unknown) {
            toast.error(localizedSettingsError(error, t, 'Failed to start MFA setup'))
        } finally {
            setLoading(false)
        }
    }, [currentPassword, hasPassword, t])

    const copySecret = async () => {
        if (!secret) return
        try {
            if (!(await writeClipboardText(secret))) throw new Error('Clipboard write failed')
            setSecretCopied(true)
            toast.success(s('Secret copied to clipboard'))
            setTimeout(() => setSecretCopied(false), 2000)
        } catch {
            toast.error(s('Failed to copy secret'))
        }
    }

    const verifyCode = async () => {
        if (!factorId || verificationCode.length !== 6) {
            toast.error(s('Please enter a 6-digit code'))
            return
        }

        setLoading(true)
        try {
            const result = await verifyMFAEnrollmentAction(
                { data: { factorId, code: verificationCode, currentPassword: hasPassword ? currentPassword : undefined } }
            )
            if ('reauthProvider' in result) {
                setReauthProvider(result.reauthProvider)
                setStep('authenticate')
                setVerificationCode('')
                return
            }
            setStep('success')
        } catch (error: unknown) {
            toast.error(localizedSettingsError(error, t, 'Invalid code. Please try again.'))
            setVerificationCode('')
        } finally {
            setLoading(false)
        }
    }

    const handleComplete = () => {
        onOpenChange(false)
        onSuccess?.()
    }

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="sm:max-w-md">
				{step === 'authenticate' && (
					<>
						<DialogHeader>
							<DialogTitle>{s('Confirm your identity')}</DialogTitle>
                        <DialogDescription>
                            {hasPassword ? s("Enter your current password") : reauthProvider
                                ? s("phraseYourLastSignInIsTooOldForThisSecurityChangeSignInAgainThenReturnHereToContinue")
                                : s("phraseContinueUsingYourRecentSocialSSOOrPasskeySignIn")}
                        </DialogDescription>
                    </DialogHeader>
                    {hasPassword && (
                        <div className="space-y-2">
                            <Label htmlFor="mfa-current-password">{s("Current password")}</Label>
                            <Input id="mfa-current-password" type="password" autoComplete="current-password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} />
                        </div>
                    )}
                    {(reauthProvider === "google" || reauthProvider === "github" || reauthProvider === "gitlab") && (
                        <OAuthButtons onlyProvider={reauthProvider} locale={isPublicLocale(locale) ? locale : undefined} returnUrl="/settings/account/mfa" />
                    )}
                    <div className="flex justify-end gap-2">
                        <Button variant="outline" onClick={() => onOpenChange(false)}>{s("Cancel")}</Button>
                        {!reauthProvider && (
                            <Button onClick={() => void startEnrollment()} disabled={loading || (hasPassword && !currentPassword)}>
                                {loading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                                {s("Continue")}
                            </Button>
                        )}
                    </div>
					</>
				)}
                {/* QR Code Step */}
                {step === 'qr-code' && (
                    <>
                        <DialogHeader>
                            <DialogTitle className="flex items-center gap-2">
                                <QrCode className="h-5 w-5" />
                                {s('Set up two-factor authentication')}
                            </DialogTitle>
                            <DialogDescription>
                                {s("phraseScanThisQRCodeWithYourAuthenticatorAppGoogleAuthenticatorAuthy1PasswordEtc")}
                            </DialogDescription>
                        </DialogHeader>

                        {loading && !qrCode ? (
                            <div className="flex items-center justify-center py-12">
                                <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
                            </div>
                        ) : (
                            <div className="space-y-4">
                                {/* QR Code */}
                                {qrCode && (
                                    <div className="flex justify-center">
                                        <div className="ph-no-capture rounded-lg border bg-white p-4">
                                            <Image
                                                src={qrCode.trim()}
                                                alt={s('MFA QR Code')}
                                                width={200}
                                                height={200}
                                                className="h-48 w-48"
                                                unoptimized
                                            />
                                        </div>
                                    </div>
                                )}

                                {/* Manual entry */}
                                {secret && (
                                    <div className="space-y-2">
                                        <Label className="text-xs text-muted-foreground">
											{s('Can&apos;t scan? Enter this code manually:')}
                                        </Label>
                                        <div className="flex items-center gap-2">
                                            <code className="ph-no-capture flex-1 rounded-md border bg-muted px-3 py-2 font-mono text-sm">
                                                {secret}
                                            </code>
                                            <Button
                                                variant="outline"
                                                size="icon"
                                                onClick={copySecret}
                                            >
                                                {secretCopied ? (
                                                    <CheckCircle2 className="h-4 w-4 text-green-600" />
                                                ) : (
                                                    <Copy className="h-4 w-4" />
                                                )}
                                            </Button>
                                        </div>
                                    </div>
                                )}

                                <div className="flex justify-end gap-2 pt-2">
                                    <Button
                                        variant="outline"
                                        onClick={() => onOpenChange(false)}
                                    >
                                        {s('Cancel')}
                                    </Button>
                                    <Button onClick={() => setStep('verify')}>
                                        {s('Next: Enter code')}
                                    </Button>
                                </div>
                            </div>
                        )}
                    </>
                )}

                {/* Verify Code Step */}
                {step === 'verify' && (
                    <>
                        <DialogHeader>
                            <DialogTitle className="flex items-center gap-2">
                                <Key className="h-5 w-5" />
                                {s('Verify your code')}
                            </DialogTitle>
                            <DialogDescription>
                                {s('Enter the 6-digit code from your authenticator app')}
                            </DialogDescription>
                        </DialogHeader>

                        <div className="space-y-4 py-4">
                            <div className="flex justify-center">
                                <InputOTP
                                    maxLength={6}
                                    value={verificationCode}
                                    onChange={setVerificationCode}
                                    onComplete={verifyCode}
                                >
                                    <InputOTPGroup>
                                        <InputOTPSlot index={0} />
                                        <InputOTPSlot index={1} />
                                        <InputOTPSlot index={2} />
                                        <InputOTPSlot index={3} />
                                        <InputOTPSlot index={4} />
                                        <InputOTPSlot index={5} />
                                    </InputOTPGroup>
                                </InputOTP>
                            </div>

                            <p className="text-center text-xs text-muted-foreground">
                                {s('The code will auto-verify when you enter all 6 digits')}
                            </p>

                            <div className="flex justify-end gap-2 pt-2">
                                <Button
                                    variant="outline"
                                    onClick={() => setStep('qr-code')}
                                    disabled={loading}
                                >
                                    {s('Back')}
                                </Button>
                                <Button
                                    onClick={verifyCode}
                                    disabled={
                                        verificationCode.length !== 6 ||
                                        loading
                                    }
                                >
                                    {loading ? (
                                        <>
                                            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                                            {s("phraseVerifying")}
                                        </>
                                    ) : (
                                        s('Verify code')
                                    )}
                                </Button>
                            </div>
                        </div>
                    </>
                )}

                {/* Success Step */}
                {step === 'success' && (
                    <>
                        <DialogHeader>
                            <DialogTitle className="flex items-center gap-2">
                                <CheckCircle2 className="h-5 w-5 text-green-600" />
                                {s('Two-factor authentication enabled')}
                            </DialogTitle>
                            <DialogDescription>
                                {s('Your account is now protected with two-factor authentication')}
                            </DialogDescription>
                        </DialogHeader>

                        <div className="space-y-4 py-4">
                            <Callout tone="success" role="status">
									{s("phraseYouAposLlNeedYourAuthenticatorAppToSignInFromNowOnKeepASecureBackupOfTheAuthenticatorConfigurationBeforeChangingDevices")}
                            </Callout>

                            <div className="flex justify-end">
                                <Button onClick={handleComplete}>
                                    {s('Done')}
                                </Button>
                            </div>
                        </div>
                    </>
                )}
            </DialogContent>
        </Dialog>
    )
}
