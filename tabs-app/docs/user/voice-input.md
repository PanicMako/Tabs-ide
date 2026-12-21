# Voice input

Open **Settings → Labs → Voice settings**. Under **Transcription**, choose where recordings go. If you use several machines, **Audio destination** chooses the machine that handles audio. **Owning environment** under **Cloud transcription credentials** chooses where to manage keys. You can prepare a key on another machine and keep dictating locally.

## Connect OpenRouter for dictation

1. Pick the machine that should hold the key. On the OpenRouter row, add or manage its key and choose **Sign in with OpenRouter**. Anyone allowed to dictate through that machine can use the credential.
2. Approve the request in your browser. If this desktop hosts the connection, return to Tabs to finish. Use **Check again** if the browser came back before the confirmation arrived.
3. For a remote machine or web session, paste the one-time code into the masked field and press Enter. **Use a code instead** starts a new attempt if the browser cannot return to this computer. Codes expire after ten minutes.
4. When you want to send audio, choose OpenRouter under **Transcribe with** and review the provider and model. The initial suggestion is `openai/whisper-large-v3-turbo`. For a connected machine, check the machine name and exact model before selecting **Allow and use**. If the model is missing from the zero-retention catalog, choose an available one. Tabs stops transcription when the approved model is unavailable.

Signing in leaves your coding accounts, model choice and audio destination unchanged. You can still paste an API key or select a configured 1Password reference. Cancelling an attempt or entering an expired code leaves the previous key in place. To remove it, open **Manage key** on the same machine and choose **Remove key**. Anyone using that credential for transcription will lose access.
