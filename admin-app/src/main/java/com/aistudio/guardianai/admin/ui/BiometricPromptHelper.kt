package com.aistudio.guardianai.admin.ui

import android.content.Context
import android.content.ContextWrapper
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import java.util.concurrent.Executor

object BiometricPromptHelper {
    fun authenticate(
        activity: FragmentActivity,
        request: BiometricRequest,
        onSigned: (ByteArray) -> Unit,
        onFailure: (String?) -> Unit,
    ) {
        val executor: Executor = ContextCompat.getMainExecutor(activity)
        val callback = object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                val signature = result.cryptoObject?.signature ?: request.signature
                val signed = runCatching { signature.sign() }.getOrNull()
                if (signed == null) {
                    onFailure("Biometric signature could not be generated. Try again.")
                } else {
                    onSigned(signed)
                }
            }

            override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                val message = when (errorCode) {
                    BiometricPrompt.ERROR_NEGATIVE_BUTTON,
                    BiometricPrompt.ERROR_USER_CANCELED,
                    BiometricPrompt.ERROR_CANCELED -> "Biometric authentication was cancelled."
                    BiometricPrompt.ERROR_LOCKOUT ->
                        "Too many attempts. Wait and try again."
                    BiometricPrompt.ERROR_LOCKOUT_PERMANENT ->
                        "Biometric authentication is locked. Unlock your device or sign out."
                    BiometricPrompt.ERROR_NO_BIOMETRICS ->
                        "No strong biometrics are enrolled on this device."
                    BiometricPrompt.ERROR_HW_UNAVAILABLE ->
                        "Biometric hardware is temporarily unavailable."
                    else -> errString.toString().takeIf { it.isNotBlank() }
                        ?: "Biometric authentication failed."
                }
                onFailure(message)
            }

            override fun onAuthenticationFailed() {
            }
        }
        try {
            request.signature.update(request.data)
        } catch (_: Exception) {
            onFailure("Biometric signature could not be prepared. Try again.")
            return
        }
        val prompt = BiometricPrompt(activity, executor, callback)
        val info = BiometricPrompt.PromptInfo.Builder()
            .setTitle(request.title)
            .setSubtitle(request.subtitle)
            .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG)
            .setNegativeButtonText("Cancel")
            .setConfirmationRequired(true)
            .build()
        try {
            prompt.authenticate(info, BiometricPrompt.CryptoObject(request.signature))
        } catch (_: Exception) {
            onFailure("Biometric prompt could not start. Try again.")
        }
    }
}

tailrec fun Context.findFragmentActivity(): FragmentActivity? = when (this) {
    is FragmentActivity -> this
    is ContextWrapper -> baseContext.findFragmentActivity()
    else -> null
}
