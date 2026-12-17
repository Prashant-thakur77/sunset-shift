package com.example.boot;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.web.servlet.MockMvc;

@SpringBootTest
@AutoConfigureMockMvc
class HelloControllerTest {
  @Autowired private MockMvc mvc;

  @Test
  void helloIsOpen() throws Exception {
    mvc.perform(get("/hello")).andExpect(status().isOk()).andExpect(content().string("hello"));
  }

  @Test
  void theFilterAddsItsHeader() throws Exception {
    mvc.perform(get("/hello")).andExpect(header().string(RequestIdFilter.HEADER, "fixed-id"));
  }

  @Test
  void adminNeedsALogin() throws Exception {
    mvc.perform(get("/admin")).andExpect(status().isUnauthorized());
  }

  @Test
  void trailingSlashStillMatches() throws Exception {
    mvc.perform(get("/hello/")).andExpect(status().isOk()).andExpect(content().string("hello"));
  }
}
