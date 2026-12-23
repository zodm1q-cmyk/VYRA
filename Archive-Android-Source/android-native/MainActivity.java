package com.vyra.archive;

import android.os.Bundle;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebViewClient;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(ExternalDrivePlugin.class);
        super.onCreate(savedInstanceState);

        // Preserve Capacitor's normal asset routing and intercept only VYRA HDD media.
        Bridge bridge = getBridge();
        if (bridge != null) {
            bridge.setWebViewClient(new BridgeWebViewClient(bridge) {
                @Override
                public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                    WebResourceResponse mediaResponse = ExternalDrivePlugin.interceptMediaRequest(
                        MainActivity.this.getApplicationContext(), request
                    );
                    return mediaResponse != null
                        ? mediaResponse
                        : super.shouldInterceptRequest(view, request);
                }
            });
        }
    }
}
